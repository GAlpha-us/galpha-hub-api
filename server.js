import crypto from 'node:crypto';
import express from 'express';
import 'dotenv/config';

const app = express();
const processedEvents = new Set();
const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || 'https://galphahub.com').split(',').map((s) => s.trim()).filter(Boolean));
const RAIL_CURRENCIES = { telebirr: { ETB: [100, 300, 1000] }, stripe: { USD: [3, 10, 25], EUR: [3, 10, 25], GBP: [3, 10, 25], AED: [15, 50, 100], CAD: [5, 15, 35], SAR: [15, 50, 100], CHF: [5, 15, 30] } };
const ALLOWED_SOURCES = new Set(['x', 'youtube', 'facebook', 'tiktok', 'google', 'telegram', 'whatsapp']);

let cache = { ts: 0, items: [] };
async function fetchLiveAndArchiveFeeds() {
  if (Date.now() - cache.ts < 300000 && cache.items.length) return cache.items;
  const seed = [
    { id: 'live-et-1', source: 'google', region: 'ethiopia', cat: 'sale', badge: 'Cash / Bank • Addis Ababa', price: 'ETB 18,500,000', publishedAt: new Date().toISOString(), title: { en: 'Detached Villa for Sale — Bole, Addis Ababa', am: 'የሚሸጥ ቪላ — ቦሌ' }, desc: { en: '4 bed • Verify cadaster & seller ID.', am: '4 መኝታ • የካዳስተር ሰነድ ያረጋግጡ።' }, url: 'https://maps.google.com/?q=Bole+Addis+Ababa' },
    { id: 'live-ae-1', source: 'google', region: 'dubai', cat: 'sale', badge: 'Cash / Escrow • Dubai', price: 'AED 2,450,000', publishedAt: new Date().toISOString(), title: { en: 'Townhouse for Sale — Dubai Hills', am: 'የሚሸጥ ታውንሃውስ — ዱባይ' }, desc: { en: '3 bed • Verify DLD & escrow.', am: '3 መኝታ • በሕጋዊ ኤስክሮው ያረጋግጡ።' }, url: 'https://maps.google.com/?q=Dubai+Hills' },
    { id: 'arc-cn-20261210', source: 'youtube', region: 'china', cat: 'news', badge: 'Archive • 2026-12-10 • YouTube', price: 'Free', publishedAt: '2026-12-10T14:00:00Z', title: { en: 'China Foreign Ministry Briefing & Trade Talks (Dec 10, 2026)', am: 'የቻይና መግለጫ (Dec 10, 2026)' }, desc: { en: 'Archived diplomatic & trade coverage from Dec 10, 2026.', am: 'የታሪክ መዝገብ።' }, url: 'https://www.youtube.com/watch?v=AFAtCSMqLqE' }
  ];
  cache = { ts: Date.now(), items: seed };
  return seed;
}

const CONNECTORS = {
  x: async () => (await fetchLiveAndArchiveFeeds()).filter((i) => i.source === 'x'),
  youtube: async () => (await fetchLiveAndArchiveFeeds()).filter((i) => i.source === 'youtube'),
  facebook: async () => (await fetchLiveAndArchiveFeeds()).filter((i) => i.source === 'facebook'),
  tiktok: async () => (await fetchLiveAndArchiveFeeds()).filter((i) => i.source === 'tiktok'),
  google: async () => (await fetchLiveAndArchiveFeeds()).filter((i) => i.source === 'google'),
  telegram: async () => (await fetchLiveAndArchiveFeeds()).filter((i) => i.source === 'telegram'),
  whatsapp: async () => (await fetchLiveAndArchiveFeeds()).filter((i) => i.source === 'whatsapp')
};

app.use((req, res, next) => {
  const origin = req.header('origin');
  if (origin && ALLOWED_ORIGINS.has(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Event-Id,X-Telebirr-Signature');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));

function normalizeItem(raw) {
  let parsed; try { parsed = new URL(raw.url); } catch { return null; }
  if (parsed.protocol !== 'https:' || !ALLOWED_SOURCES.has(raw.source)) return null;
  return { id: String(raw.id || '').slice(0, 64), source: raw.source, url: parsed.toString(), region: String(raw.region || 'global').slice(0, 24), cat: String(raw.cat || 'news').slice(0, 24), badge: String(raw.badge || `${raw.source.toUpperCase()} • Unverified`).slice(0, 60), price: String(raw.price || 'Free').slice(0, 32), publishedAt: raw.publishedAt || new Date().toISOString(), title: raw.title || { en: '' }, desc: raw.desc || { en: '' } };
}

app.get('/api/feed/search', async (req, res) => {
  const mode = req.query.mode === 'archive' ? 'archive' : 'live';
  const q = String(req.query.q || '').trim().slice(0, 80);
  const region = String(req.query.region || 'all').slice(0, 24);
  const sourceFilter = String(req.query.source || 'all').toLowerCase();
  const fromDate = mode === 'archive' && req.query.from ? Date.parse(`${req.query.from}T00:00:00Z`) : null;
  const toDate = mode === 'archive' && req.query.to ? Date.parse(`${req.query.to}T23:59:59Z`) : null;
  const keys = sourceFilter !== 'all' && ALLOWED_SOURCES.has(sourceFilter) ? [sourceFilter] : [...ALLOWED_SOURCES];
  const settled = await Promise.allSettled(keys.map((k) => CONNECTORS[k](q, region)));
  const items = settled.filter((r) => r.status === 'fulfilled' && Array.isArray(r.value)).flatMap((r) => r.value).map(normalizeItem).filter((item) => {
    if (!item) return false;
    const ts = Date.parse(item.publishedAt);
    if (Number.isFinite(fromDate) && ts < fromDate) return false;
    if (Number.isFinite(toDate) && ts > toDate) return false;
    return true;
  }).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  res.status(200).json({ mode, query: q, region, source: sourceFilter, items });
});

app.post('/api/payments/create-order', (req, res) => {
  const { rail, currency, amount, creatorId } = req.body || {};
  const allowed = RAIL_CURRENCIES[rail]?.[currency];
  if (!allowed || !allowed.includes(Number(amount)) || !creatorId) return res.status(400).json({ error: 'Unsupported rail, currency, or amount' });
  const orderId = `gh_${crypto.randomUUID()}`;
  return res.status(200).json({ orderId, rail, currency, amount: Number(amount), checkoutUrl: `${process.env.PUBLIC_APP_URL || 'https://galphahub.com'}/checkout/${orderId}` });
});

app.post('/api/webhooks/telebirr', (req, res) => {
  const sigHeader = req.header('x-telebirr-signature') || '';
  const eventId = req.header('x-event-id') || '';
  const publicKeyPem = process.env.TELEBIRR_PUBLIC_KEY_PEM;
  if (!eventId || !sigHeader || !publicKeyPem || !req.rawBody) return res.status(401).json({ error: 'Missing signature headers' });
  if (!crypto.verify('RSA-SHA256', req.rawBody, publicKeyPem, Buffer.from(sigHeader, 'base64'))) return res.status(401).json({ error: 'Invalid RSA signature' });
  if (processedEvents.has(eventId)) return res.status(200).json({ duplicate: true });
  processedEvents.add(eventId);
  return res.status(200).json({ ok: true });
});

app.get('/health', (_req, res) => res.status(200).json({ ok: true }));
app.listen(process.env.PORT || 8787);
