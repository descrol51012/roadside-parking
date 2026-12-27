// 路邊停車格查詢：後端彙整服務（Node.js 18+，無外部套件）
// 啟動：node server.js   →  http://localhost:3000
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { CITIES, cityForPoint } = require('./lib/cities');
const Nearby = require('./public/nearby');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json' };

// ---- 快取：每個縣市一份；同時間只發一次請求 ----
// 過期不久（< ttl × STALE_FACTOR）的資料先直接回傳、背景重抓（stale-while-revalidate），
// 避免使用者等官方站台回應（臺北首查約 15 秒、臺中約 12 秒）；畫面上的資料時間照實顯示。
const STALE_FACTOR = 5;
const cache = new Map();
// 沿用上一份成功資料的上限：超過就照實顯示「無法連線／無資料」，不拿舊空位數充當現況
const STALE_MAX_MS = 30 * 60 * 1000;
function refresh(city) {
  const c = cache.get(city.key);
  if (c && c.pending) return c.pending;
  const okAt = c && c.data && c.data.status === 'ok' ? (c.okAt || c.at) : null;
  const canReuse = okAt != null && Date.now() - okAt < STALE_MAX_MS;
  const reuse = (error) => {
    const prev = { ...c.data, stale: true, error };
    cache.set(city.key, { at: Date.now() - (city.ttl - 20) * 1000, okAt, data: prev });
    return prev;
  };
  const pending = city.load()
    .then((data) => {
      // 來源暫時回傳空資料（例如 TDX 高雄偶發 0 筆）：30 分鐘內有成功資料就沿用並標示
      if (data.status !== 'ok' && canReuse) return reuse(data.error || '來源暫時沒有回傳資料');
      cache.set(city.key, { at: Date.now(), okAt: data.status === 'ok' ? Date.now() : undefined, data });
      return data;
    })
    .catch((err) => {
      const error = String(err && err.message || err);
      if (canReuse) return reuse(error);
      const data = { status: err && err.code === 'no_key' ? 'no_key' : 'unreachable', error, segments: [] };
      cache.set(city.key, { at: Date.now() - (city.ttl - 20) * 1000, data });
      return data;
    });
  cache.set(city.key, { ...(c || {}), pending });
  return pending;
}
// 最近 6 小時有人查過的縣市，每 4 分鐘在背景先更新，讓下一次查詢不必等官方站台（臺北約 14 秒）
const WARM_MS = 4 * 60 * 1000, WARM_KEEP_MS = 6 * 60 * 60 * 1000;
const lastUsed = new Map();
setInterval(() => {
  for (const city of CITIES) {
    const t = lastUsed.get(city.key);
    if (t && Date.now() - t < WARM_KEEP_MS) refresh(city);
  }
}, WARM_MS).unref();
async function loadCity(city) {
  lastUsed.set(city.key, Date.now());
  const c = cache.get(city.key);
  const age = c && c.data ? Date.now() - c.at : Infinity;
  if (age < city.ttl * 1000) return c.data;
  if (age < city.ttl * 1000 * STALE_FACTOR) { refresh(city); return c.data; }
  return refresh(city);
}

async function nearby(lat, lon, radius) {
  const targets = cityForPoint(lat, lon, radius);
  const results = await Promise.all(targets.map(async (city) => ({ city, data: await loadCity(city) })));
  return Nearby.compute(lat, lon, radius, results, CITIES);
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/nearby') {
      const lat = Number(url.searchParams.get('lat'));
      const lon = Number(url.searchParams.get('lon'));
      let radius = Number(url.searchParams.get('r') || 500);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return send(res, 400, { error: '缺少 lat / lon' });
      radius = [300, 500, 1000].includes(radius) ? radius : 500;
      return send(res, 200, await nearby(lat, lon, radius));
    }
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, commit: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || null });
    if (url.pathname === '/api/sources') {
      return send(res, 200, CITIES.map((c) => ({ key: c.key, name: c.name, level: c.level, source: c.source, sourceUrl: c.sourceUrl, freq: c.freq, portal: c.portal || null })));
    }
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: '伺服器錯誤' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`路邊停車格查詢 http://localhost:${PORT}`));
  // 預先載入臺北座標索引，縮短第一次查詢時間
  setImmediate(() => { try { require('./lib/cities').CITIES[0].load().catch(() => {}); } catch {} });
}
module.exports = { nearby, server };
