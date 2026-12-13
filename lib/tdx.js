'use strict';
// 交通部 TDX 路邊停車 API（需 TDX 會員 API 金鑰）
// 設定方式（擇一）：
//   TDX_CLIENT_ID + TDX_CLIENT_SECRET  → 伺服器自動換取並快取 Access Token（效期 1 天）
//   TDX_ACCESS_TOKEN                   → 直接使用既有 Token
const { fetchText } = require('./util');

const BASE = 'https://tdx.transportdata.tw/api/basic/v1/Parking/OnStreet';
const TOKEN_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
let token = null, tokenExp = 0;

async function authHeader() {
  if (process.env.TDX_ACCESS_TOKEN) return { Authorization: `Bearer ${process.env.TDX_ACCESS_TOKEN}` };
  const id = process.env.TDX_CLIENT_ID, secret = process.env.TDX_CLIENT_SECRET;
  if (!id || !secret) return {}; // 未設定：以匿名呼叫（TDX 會回 401，由上層標示「未設定金鑰」）
  if (token && Date.now() < tokenExp) return { Authorization: `Bearer ${token}` };
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret });
  const j = JSON.parse(await fetchText(TOKEN_URL, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }));
  token = j.access_token; tokenExp = Date.now() + (Number(j.expires_in || 86400) - 600) * 1000;
  return { Authorization: `Bearer ${token}` };
}

// TDX 免費方案有每秒呼叫上限：所有請求排隊、間隔至少 700ms，遇 429 退避重試
let queue = Promise.resolve();
function throttle(fn) {
  const run = queue.then(() => fn());
  queue = run.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 700)));
  return run;
}
async function get(pathname) {
  for (let i = 0; ; i++) {
    try { return await throttle(() => getOnce(pathname)); } catch (e) {
      if (e.status === 429 && i < 4) { await new Promise((r) => setTimeout(r, 3000 * (i + 1))); continue; }
      throw e;
    }
  }
}
async function getOnce(pathname) {
  try {
    return JSON.parse(await fetchText(`${BASE}${pathname}${pathname.includes('?') ? '&' : '?'}%24format=JSON`, { headers: { ...(await authHeader()), 'Accept-Encoding': 'gzip' }, timeout: 40000 }));
  } catch (e) {
    if (e.status === 401 || e.status === 403) { const err = new Error('未設定或無效的 TDX API 金鑰'); err.code = 'no_key'; throw err; }
    throw e;
  }
}

// 在物件中找第一個「元素為物件」的陣列（TDX 各 API 外層欄位名稱不同）
function firstArray(o) {
  if (Array.isArray(o)) return o;
  for (const v of Object.values(o || {})) if (Array.isArray(v) && (!v.length || typeof v[0] === 'object')) return v;
  return [];
}
const zh = (v) => (v && typeof v === 'object' ? v.Zh_tw || v.En || '' : v || '');

// 從 WKT（POINT/LINESTRING/MULTILINESTRING/POLYGON）或座標物件取代表點
function centerOf(seg) {
  const p = seg.ParkingSegmentPosition || seg.Position || seg.SegmentPosition;
  if (p && p.PositionLat && p.PositionLon) return [p.PositionLat, p.PositionLon];
  const wkt = seg.Geometry || seg.ParkingSegmentGeometry || seg.SegmentGeometry || (seg.Shape && seg.Shape.Geometry) || '';
  const nums = String(wkt).match(/-?\d+\.\d+/g);
  if (!nums || nums.length < 2) return null;
  let lat = 0, lon = 0, n = 0;
  for (let i = 0; i + 1 < nums.length; i += 2) { lon += Number(nums[i]); lat += Number(nums[i + 1]); n++; }
  return [lat / n, lon / n];
}

const staticCache = new Map(); // 路段基本資料一天更新一次即可
async function segmentsStatic(city) {
  const c = staticCache.get(city);
  if (c && Date.now() - c.at < 24 * 3600 * 1000) return c.data;
  const list = firstArray(await get(`/ParkingSegment/City/${city}`));
  const data = {};
  for (const s of list) {
    const id = s.ParkingSegmentID;
    if (!id) continue;
    data[id] = {
      name: zh(s.ParkingSegmentName), pos: centerOf(s),
      fee: zh(s.FareDescription) || zh(s.ChargeDescription) || null,
      hours: zh(s.ServiceTimeDescription) || zh(s.ChargeTimeDescription) || zh(s.ServiceTime) || null,
    };
  }
  staticCache.set(city, { at: Date.now(), data });
  return data;
}

async function segmentNames(city) {
  const s = await segmentsStatic(city);
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.name]));
}

async function loadSegments(city) {
  const [stat, dyn] = await Promise.all([segmentsStatic(city), get(`/ParkingSegmentAvailability/City/${city}`)]);
  const list = firstArray(dyn);
  let latest = dyn.UpdateTime || dyn.SrcUpdateTime || null;
  const segments = [];
  for (const a of list) {
    const id = a.ParkingSegmentID;
    const s = stat[id];
    if (!s || !s.pos) continue;
    // 只取小客車／一般車格的剩餘數；ServiceStatus≠1（暫停服務）或負值一律視為未知
    let total = a.TotalSpaces, avail = a.AvailableSpaces;
    const sub = Array.isArray(a.Availabilities) ? a.Availabilities.find((x) => Number(x.SpaceType) === 1) : null;
    if (sub) { total = sub.NumberOfSpaces ?? total; avail = sub.AvailableSpaces ?? avail; }
    if (!(Number.isFinite(avail) && avail >= 0) || (a.ServiceStatus != null && Number(a.ServiceStatus) !== 1)) avail = null;
    segments.push({
      id, name: s.name || zh(a.ParkingSegmentName) || id, lat: s.pos[0], lon: s.pos[1],
      total: Number.isFinite(total) ? total : null, avail, level: 'segment',
      fee: s.fee, hours: s.hours, charging: null, chargingBasis: null, // ChargeStatus 實測與收費時段不符，不採用
      updatedAt: a.DataCollectTime || a.SrcUpdateTime || latest,
    });
  }
  return { status: 'ok', level: 'segment', updatedAt: latest, segments };
}

module.exports = { loadSegments, segmentNames };
