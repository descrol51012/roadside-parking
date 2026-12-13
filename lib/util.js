'use strict';

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function fetchText(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeout || 25000);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal, headers: { 'User-Agent': 'roadside-parking/1.0', ...(opts.headers || {}) } });
    const body = await r.text();
    if (!r.ok) {
      const e = new Error(`HTTP ${r.status}`);
      e.status = r.status; e.body = body.slice(0, 200);
      throw e;
    }
    return body;
  } finally { clearTimeout(t); }
}
async function fetchJSON(url, opts) { return JSON.parse(await fetchText(url, opts)); }

// 台灣時間（UTC+8，無夏令時間）
function taipeiNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { dow: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
function hm(s) {
  const m = /(\d{1,2})[:：](\d{2})/.exec(s || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
// 依「HH:MM~HH:MM」判斷目前是否在收費時段；無法判斷回傳 null
function inHours(start, end) {
  const s = hm(start), e = hm(end);
  if (s == null || e == null) return null;
  const { minutes } = taipeiNow();
  return s <= e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}
function inHoursText(text) {
  const m = /(\d{1,2}[:：]\d{2})\s*[~～\-－至到]\s*(\d{1,2}[:：]\d{2})/.exec(text || '');
  return m ? inHours(m[1], m[2]) : null;
}

// 逐格資料共用：把格位依路段彙整
function groupCells(rows) {
  const map = new Map();
  for (const r of rows) {
    let s = map.get(r.segId);
    if (!s) { s = { id: r.segId, name: r.segName, fee: r.fee, hours: r.hours, charging: r.charging ?? null, cells: [], latSum: 0, lonSum: 0, n: 0, free: 0, occ: 0, unknown: 0, updatedAt: null }; map.set(r.segId, s); }
    if (r.lat && r.lon) { s.cells.push([r.lat, r.lon, r.st]); s.latSum += r.lat; s.lonSum += r.lon; s.n++; }
    if (r.st === 1) s.free++; else if (r.st === 0) s.occ++; else s.unknown++;
    if (r.charging === true) s.charging = true;
    if (r.updatedAt && (!s.updatedAt || r.updatedAt > s.updatedAt)) s.updatedAt = r.updatedAt;
  }
  const out = [];
  for (const s of map.values()) {
    if (!s.n) continue;
    out.push({
      id: s.id, name: s.name, lat: s.latSum / s.n, lon: s.lonSum / s.n, cells: s.cells,
      total: s.free + s.occ + s.unknown, sensed: s.free + s.occ,
      // 誠實原則：只算狀態明確為「空」的格位；全部未知時 avail 為 null
      avail: s.free + s.occ > 0 ? s.free : null,
      fee: s.fee, hours: s.hours, charging: s.charging, level: 'spot', updatedAt: s.updatedAt,
    });
  }
  return out;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

module.exports = { haversine, fetchText, fetchJSON, taipeiNow, inHours, inHoursText, groupCells, mapLimit };
