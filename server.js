// 路邊停車格查詢：後端彙整服務（Node.js 18+，無外部套件）
// 啟動：node server.js   →  http://localhost:3000
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { CITIES, cityForPoint, primaryCity } = require('./lib/cities');
const { haversine } = require('./lib/util');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = path.join(__dirname, 'public');
const FAR = 3000; // 範圍內無空位時，最遠找到 3 公里
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json' };

// ---- 快取：每個縣市一份，到期才重抓；同時間只發一次請求 ----
const cache = new Map();
async function loadCity(city) {
  const c = cache.get(city.key);
  const now = Date.now();
  if (c && c.data && now - c.at < city.ttl * 1000) return c.data;
  if (c && c.pending) return c.pending;
  const pending = city.load()
    .then((data) => { cache.set(city.key, { at: Date.now(), data }); return data; })
    .catch((err) => {
      const data = { status: err && err.code === 'no_key' ? 'no_key' : 'unreachable', error: String(err && err.message || err), segments: [] };
      // 失敗時若有上一份成功資料，回傳舊資料並標示；否則回傳無法連線
      const prev = c && c.data && c.data.status === 'ok' ? { ...c.data, stale: true, error: data.error } : data;
      cache.set(city.key, { at: Date.now() - (city.ttl - 20) * 1000, data: prev });
      return prev;
    });
  cache.set(city.key, { ...(c || {}), pending });
  return pending;
}

async function nearby(lat, lon, radius) {
  const targets = cityForPoint(lat, lon, radius);
  const results = await Promise.all(targets.map(async (city) => ({ city, data: await loadCity(city) })));
  const segments = [];
  const cities = [];
  let nearestAny = null;
  for (const { city, data } of results) {
    cities.push({
      key: city.key, name: city.name, level: data.level || city.level, status: data.status,
      stale: !!data.stale, error: data.error || null, note: data.note || null,
      source: data.source || city.source, sourceUrl: city.sourceUrl, freq: data.freq || city.freq,
      portal: city.portal || null, updatedAt: data.updatedAt || null,
    });
    for (const s of data.segments || []) {
      const d = haversine(lat, lon, s.lat, s.lon);
      if (d > FAR + 2000) continue;
      // 逐格資料：用每一格算距離與空位；路段級：用路段代表點
      let freeIn = 0, nearestFree = null, minD = d;
      const consider = (flat, flon, fd, n) => {
        if (fd <= radius) freeIn += n;
        if (!nearestFree || fd < nearestFree.dist) nearestFree = { lat: flat, lon: flon, dist: Math.round(fd) };
      };
      if (s.cells && s.cells.length) {
        for (const [clat, clon, st] of s.cells) {
          const cd = haversine(lat, lon, clat, clon);
          if (cd < minD) minD = cd;
          if (st === 1) consider(clat, clon, cd, 1);
        }
        if (s.freeNoCoord) consider(s.lat, s.lon, d, s.freeNoCoord); // 空位但該格無座標：以路段代表點計
      } else if (s.avail != null && s.avail > 0) {
        consider(s.lat, s.lon, d, s.avail);
      }
      const seg = {
        id: s.id, city: city.key, cityName: city.name, name: s.name, lat: s.lat, lon: s.lon,
        dist: Math.round(minD), total: s.total ?? null, avail: s.avail ?? null, freeInRange: freeIn,
        sensed: s.sensed ?? null, fee: s.fee || null, hours: s.hours || null, charging: s.charging ?? null, chargingBasis: s.chargingBasis || null,
        level: s.level || data.level || city.level, updatedAt: s.updatedAt || data.updatedAt || null, nearestFree,
      };
      if (nearestFree && nearestFree.dist <= FAR && (!nearestAny || nearestFree.dist < nearestAny.dist)) {
        nearestAny = { name: seg.name, city: seg.cityName, level: seg.level, ...nearestFree };
      }
      if (minD <= radius) segments.push(seg);
    }
  }
  segments.sort((a, b) => (b.freeInRange > 0) - (a.freeInRange > 0) || (a.freeInRange > 0 ? a.nearestFree.dist - b.nearestFree.dist : a.dist - b.dist));
  const free = segments.reduce((n, s) => n + s.freeInRange, 0);
  return {
    query: { lat, lon, radius }, generatedAt: new Date().toISOString(), cities,
    primaryCity: (primaryCity(lat, lon) || {}).key || null,
    summary: {
      free, segments: segments.length, segmentsWithData: segments.filter((s) => s.avail != null).length,
      // 範圍內最近空位；範圍內沒有時，提供 3 公里內最近的空位
      nearest: nearestAny && nearestAny.dist <= radius ? nearestAny : null,
      nearestBeyond: nearestAny && nearestAny.dist > radius ? nearestAny : null,
    },
    segments,
  };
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
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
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
