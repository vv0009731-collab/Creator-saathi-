// CreatorSathi API v2. Node 18+  |  npm i express cors @supabase/supabase-js
const express = require('express'), cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const E = process.env;
for (const k of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'GEMINI_API_KEY', 'YOUTUBE_API_KEY'])
  if (!E[k]) { console.error('Missing env: ' + k); process.exit(1); }
const sb = createClient(E.SUPABASE_URL, E.SUPABASE_ANON_KEY);
const app = express();
app.use(cors({ origin: E.ALLOWED_ORIGIN ? E.ALLOWED_ORIGIN.split(',').map(x => x.trim()) : '*' })); // production me apni site ka URL daalo
app.use(express.json({ limit: '50kb' }));

const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e.message); if (!res.headersSent) res.status(500).json({ error: 'Server me gadbad, thodi der baad try karo' }); });
const F = (url, opt = {}) => fetch(url, { ...opt, signal: AbortSignal.timeout(20000) }); // 20s timeout

async function auth(req, res, next) {
  try {
    const { data } = await sb.auth.getUser((req.headers.authorization || '').replace('Bearer ', ''));
    if (!data?.user) return res.status(401).json({ error: 'Login karo' });
    req.uid = data.user.id; next();
  } catch { res.status(401).json({ error: 'Login karo' }); }
}
// Rate limit per user per bucket (memory me hai: ek server instance ke liye theek)
const hits = new Map();
const limit = (bucket, max) => (req, res, next) => {
  const key = bucket + req.uid, now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < 36e5);
  if (a.length >= max) return res.status(429).json({ error: 'Limit khatam, 1 ghante baad try karo' });
  a.push(now); hits.set(key, a); next();
};
setInterval(() => { const n = Date.now(); for (const [k, a] of hits) if (!a.some(t => n - t < 36e5)) hits.delete(k); }, 6e5);

// YouTube: 10 min cache taaki quota bache
const cache = new Map();
app.post('/api/channel', auth, limit('ch', 30), wrap(async (req, res) => {
  const link = String(req.body.link || '').slice(0, 200), h = link.match(/@[\w.-]+/), id = link.match(/channel\/(UC[\w-]+)/);
  if (!h && !id) return res.status(400).json({ error: '@handle ya /channel/ wala link do' });
  const q = h ? `forHandle=${encodeURIComponent(h[0])}` : `id=${id[1]}`, hit = cache.get(q);
  if (hit && Date.now() - hit.t < 6e5) return res.json(hit.d);
  const r = await F(`https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&${q}&key=${E.YOUTUBE_API_KEY}`);
  if (!r.ok) return res.status(502).json({ error: 'YouTube abhi jawab nahi de raha' });
  const c = (await r.json()).items?.[0];
  if (!c) return res.status(404).json({ error: 'Channel nahi mila' });
  const v = await (await F(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=10&playlistId=${c.contentDetails.relatedPlaylists.uploads}&key=${E.YOUTUBE_API_KEY}`)).json();
  const d = { title: c.snippet.title, avatar: c.snippet.thumbnails?.default?.url, subs: +c.statistics.subscriberCount, views: +c.statistics.viewCount, videos: +c.statistics.videoCount,
    recent: (v.items || []).map(i => ({ title: i.snippet.title, at: i.snippet.publishedAt, thumb: i.snippet.thumbnails?.medium?.url, id: i.snippet.resourceId.videoId })) };
  cache.set(q, { t: Date.now(), d }); res.json(d);
}));

const SYS = {
  checker: 'Tu CreatorSathi ka AI channel checker hai. Hinglish me. Sirf JSON: {"overall":0-100,"scores":{"setup":n,"title":n,"thumbnail":n,"consistency":n,"niche":n},"good":[3 strings],"improve":[3 strings],"plan":[3 strings]}. Sirf diye gaye data ke basis pe. Jo data nahi hai uska andaza mat lagana; thumbnail ke baare me tab hi bol jab image di gayi ho.',
  script: 'Tu YouTube script writer hai. Hinglish me. Sirf JSON: {"titles":[5],"hook":"3 sec","body":"...","cta":"...","description":"...","tags":[...],"best_time":"..."}',
  spy: 'Tu competitor analyst hai. Hinglish me. Sirf JSON: {"upload_time":"","thumb_style":"","title_formula":"","consistency":"","niche":"","plan":[3 strings]}. Sirf diye gaye video data se (upload dates, titles); jo pata nahi use "data kam hai" bol.',
  manager: 'Tu creator ka personal AI manager hai. Hinglish me, chhote practical jawab. Plain text. Views ya results ka vaada mat kar.',
  trending: 'Tu Indian YouTube trend analyst hai. Hinglish. Sirf JSON array of {"topic","why","views_estimate"}. Views estimate hi hain, pakka data nahi, ye "why" me saaf likh.'
};
app.post('/api/ai', auth, limit('ai', 20), wrap(async (req, res) => {
  const { tool, input } = req.body;
  if (!SYS[tool]) return res.status(400).json({ error: 'Galat tool' });
  if (input == null) return res.status(400).json({ error: 'Input daalo' });
  const model = E.GEMINI_MODEL || 'gemini-3.6-flash'; // model naam badalna ho to env me GEMINI_MODEL set karo
  const r = await F(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': E.GEMINI_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYS[tool] }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify(input).slice(0, 8000) }] }],
      generationConfig: { maxOutputTokens: 1500, responseMimeType: tool === 'manager' ? 'text/plain' : 'application/json' }
    })
  });
  if (!r.ok) { console.error('gemini', r.status, await r.text()); return res.status(502).json({ error: 'AI abhi busy hai' }); }
  const text = ((await r.json()).candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('');
  if (!text) return res.status(502).json({ error: 'AI ne jawab nahi diya, dobara try karo' });
  if (tool === 'manager') return res.json({ text });
  try { res.json(JSON.parse(text.replace(/```json|```/g, '').trim())); }
  catch { res.status(502).json({ error: 'AI ka jawab samajh nahi aaya, dobara try karo' }); }
}));


// AI image generation (Gemini image model). Body: { prompt, kind: 'logo'|'thumbnail'|'banner' }
const IMG = {
  logo: ['1:1', 'A clean professional YouTube channel logo, centered, bold shapes, high contrast, no watermark. '],
  thumbnail: ['16:9', 'An eye-catching YouTube thumbnail, bold readable text, high contrast, expressive, no watermark. '],
  banner: ['16:9', 'A YouTube channel banner, keep all important content in the center, no watermark. ']
};
app.post('/api/image', auth, limit('img', 5), wrap(async (req, res) => {
  const { prompt, kind } = req.body, c = IMG[kind];
  if (!c || typeof prompt !== 'string' || prompt.trim().length < 5 || prompt.length > 500) return res.status(400).json({ error: 'Prompt 5 se 500 akshar ka likho' });
  const model = E.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', signal: AbortSignal.timeout(90000),
    headers: { 'x-goog-api-key': E.GEMINI_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: c[1] + prompt.trim() }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: c[0] } } })
  });
  if (!r.ok) { console.error('gemini-image', r.status, await r.text()); return res.status(502).json({ error: 'Image AI abhi available nahi hai (model ya billing check karo)' }); }
  const part = ((await r.json()).candidates?.[0]?.content?.parts || []).find(p => (p.inlineData || p.inline_data));
  const d = part && (part.inlineData || part.inline_data), mime = d?.mimeType || d?.mime_type || '';
  if (!d?.data || !/^image\/(png|jpeg|webp)$/.test(mime)) return res.status(502).json({ error: 'AI ne image nahi banayi. Prompt badal ke try karo.' });
  res.json({ image: `data:${mime};base64,${d.data}` });
}));

app.get('/health', (_, r) => r.send('ok'));
app.listen(E.PORT || 3000, () => console.log('CreatorSathi API ready'));
