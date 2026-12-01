// CreatorSathi API v2. Node 18+  |  npm i express cors @supabase/supabase-js
const express = require('express'), cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const E = process.env;
for (const k of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'GEMINI_API_KEY', 'YOUTUBE_API_KEY'])
  if (!E[k]) { console.error('Missing env: ' + k); process.exit(1); }
const sb = createClient(E.SUPABASE_URL, E.SUPABASE_ANON_KEY);
const app = express();
app.set('trust proxy', 1); // Render ke peeche asli IP padhne ke liye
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


// ===== Free Fire Tournament registration -> owner ke WhatsApp pe (number user ko kabhi nahi dikhta) =====
const ipHits = new Map();
const ipLimit = max => (req, res, next) => {
  const k = req.ip, now = Date.now(), a = (ipHits.get(k) || []).filter(t => now - t < 36e5);
  if (a.length >= max) return res.status(429).json({ error: 'Bahut zyada koshish, 1 ghante baad try karo' });
  a.push(now); ipHits.set(k, a); next();
};
async function sendWA(text) {
  const to = E.OWNER_WHATSAPP; if (!to) return false;               // e.g. +919999999999
  if (E.CALLMEBOT_APIKEY) {                                          // Option A: CallMeBot (unofficial, simple)
    const r = await F(`https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(to)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(E.CALLMEBOT_APIKEY)}`);
    return r.ok;
  }
  if (E.WA_TOKEN && E.WA_PHONE_ID) {                                 // Option B: Meta WhatsApp Cloud API (official)
    const r = await F(`https://graph.facebook.com/${E.WA_API_VERSION || 'v21.0'}/${E.WA_PHONE_ID}/messages`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + E.WA_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/\D/g, ''), type: 'text', text: { body: text } })
    });
    if (!r.ok) console.error('wa-cloud', r.status, (await r.text()).slice(0, 300));
    return r.ok;
  }
  return false;
}
async function sendTG(text) {                                       // Telegram bot (official, free)
  if (!E.TELEGRAM_BOT_TOKEN || !E.TELEGRAM_CHAT_ID) return false;
  const r = await F(`https://api.telegram.org/bot${E.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: E.TELEGRAM_CHAT_ID, text })
  });
  if (!r.ok) console.error('telegram', r.status);
  return r.ok;
}
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
app.post('/api/tournament', ipLimit(5), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true });                      // honeypot: bots ko chup-chaap ok
  const d = { ign: clean(b.ign, 40), uid: clean(b.uid, 12), team: clean(b.team, 40), mode: clean(b.mode, 10), city: clean(b.city, 40), phone: clean(b.phone, 16), utr: clean(b.utr, 12) || undefined };
  if (d.ign.length < 2) return res.status(400).json({ error: 'Free Fire naam likho' });
  if (!/^\d{8,12}$/.test(d.uid)) return res.status(400).json({ error: 'UID sirf number hona chahiye (8-12 digit)' });
  if (!['Solo', 'Duo', 'Squad'].includes(d.mode)) return res.status(400).json({ error: 'Mode chuno' });
  if (!/^\+?\d{10,13}$/.test(d.phone)) return res.status(400).json({ error: 'Sahi WhatsApp number likho' });
  if (E.REQUIRE_UTR === '1' && !/^\d{12}$/.test(d.utr || '')) return res.status(400).json({ error: 'Payment ka 12 digit UTR number likho' });
  if (b.agree !== true) return res.status(400).json({ error: 'Sehmati ka box tick karo' });
  let saved = false;
  if (E.SUPABASE_SERVICE_KEY) {                                      // DB me bhi save (backup)
    const r = await F(`${E.SUPABASE_URL}/rest/v1/tournament_regs`, { method: 'POST',
      headers: { apikey: E.SUPABASE_SERVICE_KEY, ...(E.SUPABASE_SERVICE_KEY.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + E.SUPABASE_SERVICE_KEY }), 'content-type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(d) });
    if (r.status === 409) return res.status(409).json({ error: 'Ye UID ya UTR pehle se registered hai' });
    saved = r.ok; if (!r.ok) console.error('db', r.status);
  }
  const msg = `🔥 Free Fire Tournament Registration\nNaam: ${d.ign}\nUID: ${d.uid}\nTeam: ${d.team || '-'}\nMode: ${d.mode}\nCity: ${d.city || '-'}\nWhatsApp: ${d.phone}${d.utr ? '\nUTR (payment check karo): ' + d.utr : ''}`;
  const [w, t] = await Promise.all([sendWA(msg).catch(e => { console.error('wa', e.message); return false; }), sendTG(msg).catch(e => { console.error('tg', e.message); return false; })]);
  const sent = w || t;
  if (!sent && !saved) return res.status(502).json({ error: 'Registration abhi nahi ho pa rahi, thodi der baad try karo' });
  res.json({ ok: true });
}));


// ===== REAL trending: YouTube "most popular" India (30 min cache) =====
const TCAT = { Sab: null, Gaming: '20', Entertainment: '24', Comedy: '23', Vlog: '22', Education: '27', Music: '10' };
const tcache = new Map();
app.get('/api/trending', ipLimit(60), wrap(async (req, res) => {
  const cat = Object.prototype.hasOwnProperty.call(TCAT, req.query.cat) ? req.query.cat : 'Sab', hit = tcache.get(cat);
  if (hit && Date.now() - hit.t < 18e5) return res.json({ items: hit.items });
  const r = await F(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&chart=mostPopular&regionCode=IN&maxResults=12${TCAT[cat] ? '&videoCategoryId=' + TCAT[cat] : ''}&key=${E.YOUTUBE_API_KEY}`);
  if (r.status === 400 || r.status === 404) return res.json({ items: [] });
  if (!r.ok) { console.error('yt-trending', r.status); return res.status(502).json({ error: 'YouTube abhi jawab nahi de raha' }); }
  const items = ((await r.json()).items || []).map(v => ({ id: v.id, title: v.snippet.title, channel: v.snippet.channelTitle, views: +v.statistics?.viewCount || 0, thumb: v.snippet.thumbnails?.medium?.url || '' }));
  tcache.set(cat, { t: Date.now(), items }); res.json({ items });
}));

// ===== REAL best upload time: user ke apne videos ke views se (median), IST =====
const BK = [['Subah (5 se 12)', h => h >= 5 && h < 12], ['Dopahar (12 se 5)', h => h >= 12 && h < 17], ['Shaam (5 se 9)', h => h >= 17 && h < 21], ['Raat (9 se subah 5)', h => h >= 21 || h < 5]];
const DY = ['Ravivar', 'Somvar', 'Mangalvar', 'Budhvar', 'Guruvar', 'Shukravar', 'Shanivar'];
const median = a => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : Math.round((b[m - 1] + b[m]) / 2); };
function analyzeTimes(videos, now = Date.now()) {
  const old = videos.filter(v => now - new Date(v.at) > 3 * 864e5);             // 3 din se purane videos (views settle ho chuke)
  const ist = v => new Date(new Date(v.at).getTime() + 19800000);                 // UTC -> IST
  const buckets = BK.map(([name, f]) => { const g = old.filter(v => f(ist(v).getUTCHours())); return { name, n: g.length, med: g.length ? median(g.map(v => v.views)) : 0 }; });
  const days = DY.map((name, d) => { const g = old.filter(v => ist(v).getUTCDay() === d); return { name, n: g.length, med: g.length ? median(g.map(v => v.views)) : 0 }; });
  const top = a => { const c = a.filter(x => x.n >= 2), p = c.length ? c : a.filter(x => x.n >= 1); return p.sort((x, y) => y.med - x.med)[0]; };
  return { n: old.length, reliable: old.length >= 12, buckets: buckets.filter(b => b.n), days: days.filter(d => d.n), best: { bucket: top(buckets)?.name || '-', day: top(days)?.name || '-' } };
}
app.post('/api/besttime', auth, limit('bt', 20), wrap(async (req, res) => {
  const link = String(req.body.link || '').slice(0, 200), h = link.match(/@[\w.-]+/), id = link.match(/channel\/(UC[\w-]+)/);
  if (!h && !id) return res.status(400).json({ error: '@handle ya /channel/ wala link do' });
  const q = h ? `forHandle=${encodeURIComponent(h[0])}` : `id=${id[1]}`, K = E.YOUTUBE_API_KEY;
  const c = (await (await F(`https://www.googleapis.com/youtube/v3/channels?part=contentDetails&${q}&key=${K}`)).json()).items?.[0];
  if (!c) return res.status(404).json({ error: 'Channel nahi mila' });
  const pl = await (await F(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=${c.contentDetails.relatedPlaylists.uploads}&key=${K}`)).json();
  const ids = (pl.items || []).map(i => i.contentDetails.videoId).join(',');
  if (!ids) return res.status(404).json({ error: 'Is channel par videos nahi mile' });
  const v = await (await F(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${ids}&key=${K}`)).json();
  const out = analyzeTimes((v.items || []).map(x => ({ at: x.snippet.publishedAt, views: +x.statistics?.viewCount || 0 })));
  if (out.n < 3) return res.status(422).json({ error: 'Abhi kam videos hain (3 din se purane kam se kam 3 chahiye)' });
  res.json(out);
}));

app.get('/health', (_, r) => r.send('ok'));
app.listen(E.PORT || 3000, () => console.log('CreatorSathi API ready'));
