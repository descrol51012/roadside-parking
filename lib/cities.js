'use strict';
const fs = require('fs');
const path = require('path');
const { fetchText, fetchJSON, inHours, inHoursText, groupCells, mapLimit } = require('./util');
const tdx = require('./tdx');

// ---------------- 臺北市：北市好停車路邊即時資料（停管處） ----------------
let taipeiGeo = null;
function loadTaipeiGeo() {
  if (!taipeiGeo) taipeiGeo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'taipei_geo.json'), 'utf8'));
  return taipeiGeo;
}
const tag = (s, t) => { const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(s); return m ? m[1].trim() : ''; };
const strip0 = (s) => String(s || '').replace(/^0+(?=\d)/, '');

async function loadTaipei() {
  const xml = await fetchText('https://tcgbusfs.blob.core.windows.net/blobtcmsv/TCMSV_roadquery.xml', { timeout: 30000 });
  const geo = loadTaipeiGeo();
  const segments = [];
  let latest = '';
  for (const m of xml.matchAll(/<ROAD>([\s\S]*?)<\/ROAD>/g)) {
    const r = m[1];
    const id = tag(r, 'roadSegID');
    const g = geo[id];
    if (!g) continue; // 無座標的路段無法判斷距離，略過
    const start = tag(r, 'roadSegtimeStart'), end = tag(r, 'roadSegtimeEnd');
    const total = Number(tag(r, 'roadSegTotalValue')) || null;
    const segAvail = Number(tag(r, 'roadSegAvail'));
    const up = tag(r, 'roadSegUpdatetime'); // 20261213T182505
    const upIso = /^\d{8}T\d{6}$/.test(up) ? `${up.slice(0, 4)}-${up.slice(4, 6)}-${up.slice(6, 8)}T${up.slice(9, 11)}:${up.slice(11, 13)}:${up.slice(13, 15)}+08:00` : null;
    if (upIso && upIso > latest) latest = upIso;
    const pmap = {};
    for (const [k, v] of Object.entries(g.p)) pmap[strip0(k)] = v;
    const cells = [];
    let free = 0, occ = 0, freeNoCoord = 0;
    for (const c of r.matchAll(/<cell>([\s\S]*?)<\/cell>/g)) {
      const st = tag(c[1], 'cellStatus');
      // cellStatus：2＝空位、1＝有車；其他值（故障／未知）一律不算空位
      const s = st === '2' ? 1 : st === '1' ? 0 : -1;
      if (s === 1) free++; else if (s === 0) occ++;
      const pos = pmap[strip0(tag(c[1], 'psId'))];
      if (pos) cells.push([pos[0], pos[1], s]);
      else if (s === 1) freeNoCoord++;
    }
    const hasCells = free + occ > 0;
    segments.push({
      id, name: g.n || tag(r, 'roadSegName'), lat: g.c[0], lon: g.c[1],
      cells: hasCells ? cells : null, freeNoCoord,
      total, sensed: hasCells ? free + occ : null,
      // 逐格狀態優先；沒有感測格位時才採官方路段剩餘數（-99＝無資料→未知）
      avail: hasCells ? free : segAvail >= 0 ? segAvail : null,
      level: hasCells ? 'spot' : 'segment',
      fee: tag(r, 'roadSegFee') ? `${tag(r, 'roadSegFee')}/時` : null,
      hours: start && end ? `${start}–${end}` : null,
      charging: inHours(start, end), chargingBasis: 'hours',
      updatedAt: upIso,
    });
  }
  return { status: 'ok', level: 'spot', updatedAt: latest || null, segments };
}

// ---------------- 新北市：路邊停車空位查詢（逐格） ----------------
async function retry(fn, n) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i >= n - 1) throw e; await new Promise((r) => setTimeout(r, 800 * (i + 1))); }
  }
}
const NTPC_API = 'https://data.ntpc.gov.tw/api/datasets/54a507c4-c038-41b5-bf60-bbecb9d052c6/json';
async function loadNewTaipei() {
  // 每頁 1000 筆，抓到空頁為止（總筆數隨時段變動，約 2–3.5 萬筆）。
  // 來源每 2 分鐘整批更新，更新中途可能回傳較短的頁面：不以短頁判斷結尾，並以 id 去重。
  const byId = new Map();
  let page = 0, done = false;
  while (!done && page < 80) {
    const batch = await mapLimit([page, page + 1, page + 2, page + 3, page + 4], 5, (p) => retry(() => fetchJSON(`${NTPC_API}?page=${p}&size=1000`, { timeout: 40000 }), 3));
    for (const b of batch) {
      if (!Array.isArray(b) || b.length === 0) { done = true; continue; }
      for (const x of b) byId.set(x.id, x);
    }
    page += 5;
  }
  const rows = [...byId.values()];
  // 筆數過少代表抓到不完整的資料：視為失敗（沿用上一份或標示無法連線），不輸出殘缺的空位數
  if (rows.length < 5000) throw new Error(`新北市資料不完整（僅 ${rows.length} 筆）`);
  if (!rows.length) throw new Error('新北市資料為空');
  const cells = [];
  for (const x of rows) {
    // 只計一般汽車格（不含身障、卸貨、接送區、大型車、時段性禁停）
    if (x.name !== '汽車停車位') continue;
    // parkingstatus：2＝空位、1＝有車；3（無感測器）、4、5 及其他一律視為未知
    const st = x.parkingstatus === '2' ? 1 : x.parkingstatus === '1' ? 0 : -1;
    cells.push({
      segId: x.roadid, segName: x.roadname, lat: Number(x.latitude), lon: Number(x.longitude), st,
      fee: x.paycash || x.pay || null, hours: [x.day, x.hour].filter(Boolean).join(' ') || null,
      charging: x.isnowcash === 'true',
    });
  }
  const segments = groupCells(cells).map((s) => ({ ...s, chargingBasis: 'official' }));
  return { status: 'ok', level: 'spot', updatedAt: new Date().toISOString(), segments };
}

// ---------------- 臺南市：停車資訊網「智慧停車」路段（路段級即時） ----------------
async function loadTainan() {
  const list = await fetchJSON('https://parkweb.tainan.gov.tw/api/parking.php?mode=0&typeId=5', { timeout: 30000 });
  if (!Array.isArray(list)) throw new Error('臺南市資料格式錯誤');
  let latest = '';
  const segments = list.map((x) => {
    const [lat, lon] = String(x.lnglat || '').split(',').map(Number);
    const up = x.update_time ? x.update_time.replace(' ', 'T') + '+08:00' : null;
    if (up && up > latest) latest = up;
    const total = Number(x.car_total) || null;
    const avail = Number.isInteger(x.car) && x.car >= 0 ? x.car : null;
    return {
      id: x.code || x.id, name: x.name, lat, lon, total, avail, level: 'segment',
      fee: x.chargeFee || null, hours: x.chargeTime || null,
      charging: inHoursText(x.chargeTime), chargingBasis: 'hours', updatedAt: up,
    };
  }).filter((s) => s.lat && s.lon);
  return { status: 'ok', level: 'segment', updatedAt: latest || null, segments, note: '臺南市官方即時資料為路段剩餘格數（地磁偵測），非逐格位置' };
}

// ---------------- 臺中市：路邊剩餘車位（逐格），連不上改用 TDX ----------------
const TC_API = 'https://newdatacenter.taichung.gov.tw/api/v1/no-auth/resource.download?rid=1744bc00-cd16-48f3-9632-309f364662bb';
function findArray(o) {
  if (Array.isArray(o)) return o;
  if (o && typeof o === 'object') for (const v of Object.values(o)) { const a = findArray(v); if (a && a.length && typeof a[0] === 'object') return a; }
  return null;
}
async function loadTaichung() {
  try {
    const raw = findArray(await fetchJSON(TC_API, { timeout: 40000 })) || [];
    const cells = [];
    for (const x of raw) {
      if (String(x.PS_type ?? x.ps_type ?? '0') !== '0') continue; // 只計一般車格
      const s = String(x.status ?? x.Status);
      // status：0＝沒有車（空位）、1＝有車、2＝地磁故障（未知）
      const st = s === '0' ? 1 : s === '1' ? 0 : -1;
      cells.push({ segId: String(x.Section_ID ?? x.section_id), segName: null, lat: Number(x.Lat ?? x.lat), lon: Number(x.Lng ?? x.lng), st });
    }
    if (!cells.length) throw new Error('臺中市資料為空');
    let names = {};
    try { names = await tdx.segmentNames('Taichung'); } catch { /* TDX 未設定時只顯示路段編號 */ }
    const segments = groupCells(cells).map((s) => ({ ...s, name: names[s.id] || `臺中路段 ${s.id}`, chargingBasis: null }));
    return { status: 'ok', level: 'spot', updatedAt: new Date().toISOString(), segments, source: '臺中市政府交通局 路邊剩餘車位（逐格）' };
  } catch (err) {
    const t = await tdx.loadSegments('Taichung').catch((e) => ({ status: e.code === 'no_key' ? 'no_key' : 'unreachable', error: e.message, segments: [] }));
    if (t.status === 'ok') return { ...t, source: '交通部 TDX 路邊停車路段剩餘位（臺中市官方站台無法連線時的備援）', note: `臺中市官方站台連線失敗（${err.message}），改用 TDX 路段級資料` };
    return { status: 'unreachable', error: `臺中市官方：${err.message}；TDX：${t.error || t.status}`, segments: [] };
  }
}

// ---------------- 桃園市：TDX 路段剩餘格位 ----------------
async function loadTaoyuan() {
  const t = await tdx.loadSegments('Taoyuan');
  return { ...t, note: '桃園市為路段級剩餘格數（TDX），非逐格' };
}

// ---------------- 高雄市：無公開逐格 API；嘗試 TDX，否則只給官方入口 ----------------
async function loadKaohsiung() {
  let err = null;
  try {
    const t = await tdx.loadSegments('Kaohsiung');
    if (t.segments.length) return { ...t, note: '高雄市為路段級剩餘格數（TDX），非逐格' };
  } catch (e) { err = e; }
  if (err && err.code !== 'no_key') throw err; // 連線／限流錯誤：交給快取層重試並沿用上一份資料
  return { status: 'no_data', segments: [], error: err ? err.message : null, note: '高雄市目前未取得即時路邊格位資料，請至官方「高雄市公有停車場服務網」查詢' };
}

// 縣市範圍（約略外框，含行政區邊界外少許緩衝）
const CITIES = [
  { key: 'taipei', name: '臺北市', bbox: [24.96, 121.45, 25.21, 121.67], center: [25.0375, 121.5637], level: 'spot', ttl: 60, load: loadTaipei,
    source: '臺北市停車管理工程處 北市好停車路邊即時資料（TCMSV_roadquery）＋data.taipei 路邊停車格位圖層', sourceUrl: 'https://data.taipei/dataset/detail?id=5a911ea5-1694-4301-808e-e1780d971611', freq: '約每 5 分鐘（實測）' },
  { key: 'newtaipei', name: '新北市', bbox: [24.67, 121.28, 25.30, 122.01], center: [25.0118, 121.4652], level: 'spot', ttl: 120, load: loadNewTaipei,
    source: '新北市政府交通局 新北市路邊停車空位查詢（逐格）', sourceUrl: 'https://data.gov.tw/dataset/122901', freq: '每 2 分鐘' },
  { key: 'taoyuan', name: '桃園市', bbox: [24.58, 120.98, 25.13, 121.48], center: [24.9936, 121.3010], level: 'segment', ttl: 60, load: loadTaoyuan,
    source: '交通部 TDX 路邊停車路段剩餘位動態資料（桃園市）', sourceUrl: 'https://data.gov.tw/dataset/174353', freq: '來源約每 5 分鐘（TDX SrcUpdateInterval=300 秒）' },
  { key: 'taichung', name: '臺中市', bbox: [23.99, 120.46, 24.45, 121.45], center: [24.1477, 120.6736], level: 'spot', ttl: 180, load: loadTaichung,
    source: '臺中市政府交通局 臺中市路邊剩餘車位（逐格）', sourceUrl: 'https://data.gov.tw/dataset/158166', freq: '每 10 分鐘' },
  { key: 'tainan', name: '臺南市', bbox: [22.88, 120.03, 23.42, 120.66], center: [22.9928, 120.2050], level: 'segment', ttl: 60, load: loadTainan,
    source: '臺南市停車資訊網 API（智慧停車路段）', sourceUrl: 'https://parkweb.tainan.gov.tw/', freq: '約每 1–10 分鐘' },
  { key: 'kaohsiung', name: '高雄市', bbox: [22.46, 120.17, 23.47, 121.05], center: [22.6273, 120.3014], level: 'segment', ttl: 60, load: loadKaohsiung,
    source: '交通部 TDX 路邊停車路段剩餘位動態資料（高雄市）；無資料時提供高雄市公有停車場服務網入口', sourceUrl: 'https://data.gov.tw/dataset/174353', freq: '即時（TDX 依來源推送）', portal: 'https://kpp.tbkc.gov.tw/' },
];

// 依座標找出涵蓋的縣市（邊界附近可能同時查兩個縣市）
function cityForPoint(lat, lon, radius) {
  const pad = radius / 111000;
  const hits = CITIES.filter(({ bbox: [s, w, n, e] }) => lat >= s - pad && lat <= n + pad && lon >= w - pad && lon <= e + pad);
  return hits;
}

// 座標所在的主要縣市：外框實際包含該點者，取面積最小的（臺北市在新北市外框內）
function primaryCity(lat, lon) {
  const area = ({ bbox: [s, w, n, e] }) => (n - s) * (e - w);
  return CITIES.filter(({ bbox: [s, w, n, e] }) => lat >= s && lat <= n && lon >= w && lon <= e).sort((a, b) => area(a) - area(b))[0] || null;
}

module.exports = { CITIES, cityForPoint, primaryCity };
