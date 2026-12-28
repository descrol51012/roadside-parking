'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const PLACES = [
    { name: '臺北車站', lat: 25.0478, lon: 121.5170 },
    { name: '板橋車站', lat: 25.0141, lon: 121.4637 },
    { name: '桃園車站', lat: 24.9892, lon: 121.3137 },
    { name: '臺中車站', lat: 24.1372, lon: 120.6869 },
    { name: '臺南車站', lat: 22.9971, lon: 120.2127 },
    { name: '高雄車站', lat: 22.6394, lon: 120.3025 },
  ];
  const REFRESH_MS = 60 * 1000;
  const state = { lat: null, lon: null, label: '', radius: 500, data: null, timer: null, loading: false,
    onlyFree: (() => { try { return localStorage.getItem('onlyFree') === '1'; } catch { return false; } })() };

  // ---------- 地圖（載入失敗時隱藏，清單照常） ----------
  let map = null, layer = null, meMarker = null, circle = null;
  const markers = new Map(); // 路段 key → 地圖標記（清單與地圖連動用）
  const segKey = (s) => `${s.city}:${s.id}`;
  try {
    if (window.L && !window.__noLeaflet) {
      map = L.map('map', { zoomControl: false, attributionControl: true }).setView([25.04, 121.55], 15);
      const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
      let tileErr = 0;
      tiles.on('tileerror', () => { if (++tileErr > 12) $('#map').classList.add('hidden'); });
      layer = L.layerGroup().addTo(map);
    } else throw new Error('no leaflet');
  } catch { map = null; $('#map').classList.add('hidden'); }

  // ---------- 工具 ----------
  const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} 公里` : `${m} 公尺`);
  const navUrl = (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hhmm = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' }); };
  // 不是今天的資料時間要帶日期，避免把舊資料誤認為現況
  const when = (iso) => {
    const t = hhmm(iso); if (!t) return '';
    const day = (x) => new Date(x).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });
    return day(iso) === day(Date.now()) ? t : `${day(iso)} ${t}`;
  };
  const radiusText = (r) => (r >= 1000 ? '1 公里' : `${r} 公尺`);
  const chargeText = (s) => {
    if (s.charging == null) return '';
    if (s.chargingBasis === 'official') return s.charging ? '<span class="on">收費中</span>' : '現在不收費';
    return s.charging ? '<span class="on">收費時段內</span>' : '非收費時段';
  };

  // ---------- 畫面 ----------
  function renderAnswer() {
    const d = state.data, el = $('#answer');
    if (!d) return;
    const { summary: sm, cities } = d;
    const okCities = cities.filter((c) => c.status === 'ok');
    const where = state.label ? `${esc(state.label)}附近` : '附近';
    let html = '';
    const prim = cities.find((c) => c.key === d.primaryCity);
    if (!cities.length) {
      html = `<p class="where">${where} ${radiusText(d.query.radius)}內</p><p class="big">這裡不在六都即時資料範圍內</p>
        <p class="near muted">目前支援臺北、新北、桃園、臺中、臺南、高雄的路邊停車格。</p>`;
    } else if (!okCities.length || (prim && prim.status !== 'ok' && !(sm.free > 0))) {
      html = `<p class="where">${where} ${radiusText(d.query.radius)}內</p><p class="big">目前沒有可用的即時空位資料</p>`;
    } else if (sm.free > 0 && sm.nearest) {
      html = `<p class="where">${where} ${radiusText(d.query.radius)}內</p><p class="big"><b>${sm.free}</b> 格空位${deltaHtml(sm.free, state.prevFree)}</p>
        <p class="near">最近空位：<strong>${esc(sm.nearest.name)}</strong>，約 ${fmtDist(sm.nearest.dist)}${sm.nearest.level === 'segment' ? '<span class="tag lvl">路段級</span>' : ''}</p>
        <a class="nav-btn" href="${navUrl(sm.nearest.lat, sm.nearest.lon)}" target="_blank" rel="noopener">導航到最近空位</a>`;
    } else {
      html = `<p class="where">${where} ${radiusText(d.query.radius)}內</p><p class="big"><b class="zero">0</b> 格空位${deltaHtml(0, state.prevFree)}</p>`;
      if (sm.nearestBeyond) {
        html += `<p class="near">最近的空位在 <strong>${esc(sm.nearestBeyond.name)}</strong>，約 ${fmtDist(sm.nearestBeyond.dist)}</p>
          <a class="nav-btn" href="${navUrl(sm.nearestBeyond.lat, sm.nearestBeyond.lon)}" target="_blank" rel="noopener">導航到該空位</a>`;
      } else if (sm.segments === 0) {
        html += `<p class="near muted">附近沒有提供即時資料的收費路段（可能不在感測範圍或非收費時段）。</p>`;
      } else {
        html += `<p class="near muted">3 公里內查無可確認的空位。</p>`;
      }
    }
    const upd = okCities.map((c) => `${c.name.replace(/市$/, '')} ${when(c.updatedAt) || '—'}`).join('・');
    const metaParts = [upd ? `資料時間 ${upd}` : '', d.snapshotAt ? `快照 ${hhmm(d.snapshotAt)}` : ''].filter(Boolean);
    html += `<p class="meta"><span>${metaParts.join('｜')}</span>
      <button type="button" id="refreshBtn" class="refresh" aria-label="立即更新">↻ <span id="countdown">每分鐘自動更新</span></button></p>`;
    el.innerHTML = html;

    // 覆蓋範圍提示（只顯示有狀況的縣市）
    const notes = [];
    for (const c of cities) {
      // 只提示查詢點所在縣市，或結果中真的有該縣市路段者
      if (c.key !== d.primaryCity && !d.segments.some((s) => s.city === c.key)) continue;
      if (c.status === 'ok' && c.level === 'segment' && c.note) notes.push(`${esc(c.note)}。`);
      else if (c.status === 'no_data') notes.push(`${esc(c.note)}${c.portal ? `：<a href="${c.portal}" target="_blank" rel="noopener">開啟官方查詢</a>` : ''}`);
      else if (c.status === 'no_key') notes.push(`${c.name}即時資料需透過交通部 TDX 取得，伺服器尚未設定 TDX 金鑰，因此不顯示${c.name}空位。`);
      else if (c.status === 'unreachable') notes.push(`${c.name}官方資料暫時無法連線，不顯示${c.name}空位。${c.portal ? `<a href="${c.portal}" target="_blank" rel="noopener">官方查詢</a>` : ''}`);
      if (c.stale) notes.push(`${c.name}資料更新失敗，目前顯示上一次成功的資料（${when(c.updatedAt)}）。`);
    }
    if (d.snapshotAt) {
      const age = (Date.now() - new Date(d.snapshotAt)) / 60000;
      if (age > 30) notes.unshift(`資料快照已 ${Math.round(age)} 分鐘未更新（排程延遲），空位可能已變動。`);
    }
    $('#notices').innerHTML = notes.map((n) => `<div class="notice">${n}</div>`).join('');
  }

  // 與上一次自動更新比較的增減（換地點或半徑時重算）
  function deltaHtml(now, prev) {
    if (prev == null || now == null || now === prev) return '';
    const d = now - prev;
    return `<span class="delta ${d > 0 ? 'up' : 'down'}" title="與上次更新相比">${d > 0 ? '↑' : '↓'}${Math.abs(d)}</span>`;
  }
  function countHtml(s) {
    if (s.avail == null) return `<b class="unk">未知</b><small> / ${s.total ?? '—'} 格</small>`;
    const n = s.avail;
    const prev = state.prevAvail ? state.prevAvail.get(segKey(s)) : null;
    return `<b class="${n > 0 ? '' : 'zero'}">${n}</b><small> / ${s.total ?? '—'}</small><small> 格</small>${deltaHtml(n, prev)}`;
  }

  function renderList() {
    const d = state.data, ul = $('#list');
    if (!d) return;
    const nFree = d.segments.filter((s) => s.avail > 0).length;
    $('#listbar').innerHTML = d.segments.length ? `<span>${d.segments.length} 個路段・${nFree} 個有空位</span>
      <button type="button" id="onlyFree" class="toggle" aria-pressed="${state.onlyFree}">只看有空位</button>` : '';
    const list = visibleSegments();
    if (state.onlyFree && !list.length && d.segments.length) { ul.innerHTML = '<li class="empty">目前範圍內沒有有空位的路段</li>'; return; }
    ul.innerHTML = list.map((s, i) => {
      const go = s.nearestFree || (s.avail > 0 ? { lat: s.lat, lon: s.lon } : null);
      const info = [chargeText(s), s.fee, s.hours].filter(Boolean).map((x) => (x.startsWith('<') ? x : esc(x))).join('・');
      const sensed = s.level === 'spot' && s.sensed != null && s.total && s.sensed < s.total ? `・感測 ${s.sensed} 格` : '';
      const key = segKey(s);
      return `<li class="seg${key === state.focusKey ? ' focus' : ''}" id="seg-${i}" data-key="${esc(key)}" tabindex="0" role="button" aria-label="${esc(s.name)}，在地圖上顯示">
        <h3>${esc(s.name)}${s.level === 'segment' ? '<span class="tag lvl">路段級</span>' : ''}</h3>
        <div class="count" title="剩餘／總格數">${countHtml(s)}</div>
        <div class="info">${fmtDist(s.nearestFree ? s.nearestFree.dist : s.dist)}・${esc(s.cityName)}${sensed}${info ? `<span class="fare">${info}</span>` : ''}</div>
        ${go ? `<a class="go" href="${navUrl(go.lat, go.lon)}" target="_blank" rel="noopener">導航 ›</a>` : ''}
      </li>`;
    }).join('');
  }

  function renderMap() {
    if (!map || !state.data) return;
    const d = state.data;
    layer.clearLayers();
    markers.clear();
    const reopen = state.popupKey;
    const here = [d.query.lat, d.query.lon];
    if (meMarker) meMarker.remove();
    meMarker = L.marker(here, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000 }).addTo(map);
    if (circle) circle.remove();
    circle = L.circle(here, { radius: d.query.radius, color: '#0f766e', weight: 1, fillOpacity: 0.05 }).addTo(map);
    visibleSegments().forEach((s, i) => {
      const n = s.avail;
      const cls = n == null ? 'unk' : n > 0 ? 'free' : 'full';
      const pos = s.nearestFree ? [s.nearestFree.lat, s.nearestFree.lon] : [s.lat, s.lon];
      const m = L.marker(pos, { icon: L.divIcon({ className: '', html: `<div class="pin ${cls}">${n == null ? '?' : n}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }) });
      const go = s.nearestFree || (s.avail > 0 ? { lat: s.lat, lon: s.lon } : null);
      m.bindPopup(`<strong>${esc(s.name)}</strong>${s.level === 'segment' ? '（路段級）' : ''}<br>
        剩餘 ${n == null ? '未知' : n} / ${s.total ?? '—'} 格・${fmtDist(s.dist)}<br>
        ${esc(s.fee || '')}${s.hours ? `・${esc(s.hours)}` : ''}<br>
        ${go ? `<a href="${navUrl(go.lat, go.lon)}" target="_blank" rel="noopener">Google Maps 導航</a>` : ''}`);
      const key = segKey(s);
      // 點標記 → 清單標示並捲動到該路段卡片
      m.on('click', () => { setFocus(key); const li = document.querySelector(`.seg[data-key="${CSS.escape(key)}"]`); if (li) li.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
      m.on('popupopen', () => { state.popupKey = key; });
      m.on('popupclose', () => { if (state.popupKey === key) state.popupKey = null; });
      m.addTo(layer);
      markers.set(key, m);
    });
    // 自動更新時不改變使用者正在看的位置與彈出視窗
    if (!state.keepView) map.fitBounds(circle.getBounds(), { padding: [8, 8] });
    if (reopen && markers.has(reopen)) markers.get(reopen).openPopup();
  }

  function visibleSegments() {
    const segs = state.data ? state.data.segments : [];
    return state.onlyFree ? segs.filter((s) => s.avail > 0) : segs;
  }
  $('#listbar').addEventListener('click', (e) => {
    if (!e.target.closest('#onlyFree')) return;
    state.onlyFree = !state.onlyFree;
    try { localStorage.setItem('onlyFree', state.onlyFree ? '1' : ''); } catch {}
    state.keepView = true; renderList(); renderMap();
  });

  function setFocus(key) {
    state.focusKey = key;
    document.querySelectorAll('.seg').forEach((e) => e.classList.toggle('focus', e.dataset.key === key));
  }
  // 點清單卡片 → 地圖移到該標記並開啟彈出視窗
  function showOnMap(key) {
    setFocus(key);
    const m = markers.get(key);
    if (!map || !m) return;
    $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    map.setView(m.getLatLng(), Math.max(map.getZoom(), 17), { animate: true });
    m.openPopup();
  }
  $('#list').addEventListener('click', (e) => {
    if (e.target.closest('a')) return; // 導航連結照常開啟
    const li = e.target.closest('.seg'); if (li) showOnMap(li.dataset.key);
  });
  $('#list').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const li = e.target.closest('.seg'); if (li && !e.target.closest('a')) { e.preventDefault(); showOnMap(li.dataset.key); }
  });

  function renderFoot(sources) {
    $('#foot').innerHTML = `<details><summary>資料來源與更新頻率</summary><ul>${sources.map((s) =>
      `<li>${esc(s.name)}：<a href="${s.sourceUrl}" target="_blank" rel="noopener">${esc(s.source)}</a>（${esc(s.freq)}${s.level === 'segment' ? '，路段級' : '，逐格'}）</li>`).join('')}</ul>
      <p>狀態未知或感測器故障的格位不計為空位。空位可能在你抵達前被停走，請以現場為準。</p></details>`;
  }

  // ---------- 資料 ----------
  // ---------- 資料取得：有後端用 API；部署在靜態主機（GitHub Pages）時讀快照檔自行計算 ----------
  let mode = null; // 'api' | 'static'
  const snap = { index: null, at: 0, files: {} };
  async function detectMode() {
    if (mode) return mode;
    if (/\.github\.io$/.test(location.hostname)) return (mode = 'static');
    try {
      const r = await fetch('api/sources');
      const j = r.ok && /json/.test(r.headers.get('content-type') || '') ? await r.json() : null;
      if (Array.isArray(j)) { mode = 'api'; renderFoot(j); return mode; }
    } catch { /* 改用靜態模式 */ }
    mode = 'static';
    return mode;
  }
  async function loadIndex() {
    if (snap.index && Date.now() - snap.at < 50 * 1000) return snap.index;
    const r = await fetch(`data/index.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`資料檔 HTTP ${r.status}`);
    snap.index = await r.json(); snap.at = Date.now();
    if (!snap.footDone) { renderFoot(snap.index.cities); snap.footDone = true; }
    return snap.index;
  }
  async function loadCityFile(key, version) {
    const f = snap.files[key];
    if (f && f.version === version) return f.data;
    const r = await fetch(`data/${key}.json?v=${encodeURIComponent(version)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`資料檔 HTTP ${r.status}`);
    const data = await r.json();
    snap.files[key] = { version, data };
    return data;
  }
  async function fetchNearby(lat, lon, radius) {
    if ((await detectMode()) === 'api') {
      const r = await fetch(`api/nearby?lat=${lat}&lon=${lon}&r=${radius}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }
    const idx = await loadIndex();
    const targets = Nearby.citiesForPoint(idx.cities, lat, lon, radius);
    const results = await Promise.all(targets.map(async (city) => ({ city, data: await loadCityFile(city.key, idx.generatedAt) })));
    const out = Nearby.compute(lat, lon, radius, results, idx.cities);
    out.snapshotAt = idx.generatedAt;
    return out;
  }

  async function query({ silent } = {}) {
    if (state.lat == null || state.loading) return;
    state.loading = true;
    tickCountdown();
    if (!silent) {
      skeleton('查詢中…');
      // 載入中先把地圖移到查詢點並清掉舊標記，避免看到上一個地點或預設位置
      if (map) { layer.clearLayers(); markers.clear(); map.setView([state.lat, state.lon], 16, { animate: false }); }
    }
    try {
      const next = await fetchNearby(state.lat, state.lon, state.radius);
      // 自動更新時記下上一次的空位數，用來顯示 ↑↓；換地點／半徑則不比較
      const old = silent && state.data;
      state.prevFree = old && old.summary ? old.summary.free : null;
      state.prevAvail = old ? new Map(old.segments.filter((s) => s.avail != null).map((s) => [segKey(s), s.avail])) : null;
      state.data = next;
      state.keepView = !!silent;
      if (!silent) { state.focusKey = null; state.popupKey = null; }
      renderAnswer(); renderList(); renderMap();
    } catch (e) {
      if (!silent || !state.data) $('#answer').innerHTML = `<p class="big">查詢失敗</p><p class="muted">請稍後再試（${esc(e.message)}）</p>`;
    } finally {
      state.loading = false;
    }
    clearTimeout(state.timer);
    state.nextAt = Date.now() + REFRESH_MS;
    state.timer = setTimeout(() => { if (!document.hidden) query({ silent: true }); }, REFRESH_MS);
    tickCountdown();
  }

  // ---------- 載入中骨架畫面 ----------
  function skeleton(msg) {
    $('#answer').innerHTML = `<p class="muted status">${esc(msg)}</p>
      <div class="sk sk-big"></div><div class="sk sk-line"></div><div class="sk sk-btn"></div>`;
    $('#notices').innerHTML = ''; $('#listbar').innerHTML = '';
    $('#list').innerHTML = '<li class="sk-card" aria-hidden="true"><div class="sk sk-line"></div><div class="sk sk-line short"></div></li>'.repeat(3);
  }

  // ---------- 手動更新：點「↻ N 秒後更新」或在頁面頂端下拉 ----------
  async function manualRefresh() {
    if (state.lat == null || state.loading) return false;
    await query({ silent: true });
    return true;
  }
  function tickCountdown() {
    const el = $('#countdown'); if (!el) return;
    if (state.loading) { el.textContent = '更新中…'; return; }
    const sec = Math.max(0, Math.ceil(((state.nextAt || 0) - Date.now()) / 1000));
    el.textContent = sec > 0 ? `${sec} 秒後更新` : '即將更新';
  }
  setInterval(tickCountdown, 1000);
  $('#answer').addEventListener('click', (e) => {
    if (!e.target.closest('#refreshBtn')) return;
    const el = $('#countdown'); if (el) el.textContent = '更新中…';
    manualRefresh();
  });

  const ptr = $('#ptr'), PTR_MAX = 90, PTR_GO = 60;
  let pullStart = null, pull = 0;
  const setPull = (h, text, cls = '') => { ptr.style.height = `${h}px`; ptr.className = `ptr ${cls}`; ptr.firstElementChild.textContent = text; };
  document.addEventListener('touchstart', (e) => {
    // 在地圖上拖曳是移動地圖，不觸發下拉更新
    if (window.scrollY > 0 || state.loading || state.lat == null || e.touches.length !== 1 || e.target.closest('#map, .top')) { pullStart = null; return; }
    pullStart = e.touches[0].clientY; pull = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (pullStart == null) return;
    const dy = e.touches[0].clientY - pullStart;
    if (dy <= 0 || window.scrollY > 0) { if (pull) setPull(0, ''); pull = 0; return; }
    e.preventDefault();
    pull = Math.min(dy * 0.5, PTR_MAX);
    setPull(pull, pull >= PTR_GO ? '放開即可更新' : '下拉重新整理', 'pulling');
  }, { passive: false });
  document.addEventListener('touchend', async () => {
    if (pullStart == null) return;
    pullStart = null;
    if (pull < PTR_GO) { setPull(0, ''); pull = 0; return; }
    pull = 0;
    setPull(44, '更新中…', 'busy');
    const ok = await manualRefresh();
    setPull(44, ok ? `已更新 ${hhmm(new Date().toISOString())}` : '更新中，請稍候', 'done');
    setTimeout(() => setPull(0, ''), 900);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.data && Date.now() - new Date(state.data.generatedAt) > REFRESH_MS) query({ silent: true }); });

  function setPlace(lat, lon, label) {
    state.lat = +lat.toFixed(6); state.lon = +lon.toFixed(6); state.label = label || '';
    const u = new URL(location.href);
    u.searchParams.set('lat', state.lat); u.searchParams.set('lon', state.lon);
    if (label) u.searchParams.set('q', label); else u.searchParams.delete('q');
    history.replaceState(null, '', u);
    query();
  }

  function locate() {
    if (!navigator.geolocation) { $('#answer').innerHTML = '<p class="muted">此瀏覽器不支援定位，請輸入地點或點選下方快捷地點。</p>'; return; }
    skeleton('正在取得你的位置…');
    navigator.geolocation.getCurrentPosition(
      (p) => setPlace(p.coords.latitude, p.coords.longitude, ''),
      () => { $('#answer').innerHTML = '<p class="muted">無法取得位置（可能未授權定位）。請輸入地點或點選下方快捷地點。</p>'; },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  }

  async function geocode(text) {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
    if (m) return { lat: +m[1], lon: +m[2], label: '' };
    const find = async (q) => {
      const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=tw&accept-language=zh-TW&q=${encodeURIComponent(q)}`;
      let r;
      try { r = await fetch(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) }); }
      catch { throw Object.assign(new Error('offline'), { kind: 'network' }); }
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { kind: 'network' });
      return r.json();
    };
    let j = await find(text);
    // 「台／臺」寫法不同時再試一次
    const alt = /台/.test(text) ? text.replace(/台/g, '臺') : /臺/.test(text) ? text.replace(/臺/g, '台') : null;
    if (!j.length && alt) j = await find(alt);
    if (!j.length) throw Object.assign(new Error('notfound'), { kind: 'notfound' });
    return { lat: +j[0].lat, lon: +j[0].lon, label: text };
  }

  // ---------- 最近搜尋（只存在這支手機的瀏覽器，最多 5 筆） ----------
  const RECENT_KEY = 'recentPlaces';
  const loadRecent = () => { try { const a = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(a) ? a.slice(0, 5) : []; } catch { return []; } };
  function saveRecent(p) {
    if (!p.name || PLACES.some((x) => x.name === p.name)) return;
    const a = [p, ...loadRecent().filter((x) => x.name !== p.name)].slice(0, 5);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(a)); } catch {}
    renderChips();
  }
  function renderChips() {
    const rec = loadRecent();
    $('#chips').innerHTML = rec.map((p, i) => `<button type="button" class="recent" data-r="${i}" aria-label="最近搜尋：${esc(p.name)}">${esc(p.name)}</button>`).join('')
      + PLACES.map((p, i) => `<button type="button" data-i="${i}">${p.name}</button>`).join('')
      + (rec.length ? '<button type="button" class="clear" data-clear="1">清除紀錄</button>' : '');
  }
  function searchError(t, err) {
    const tips = err.kind === 'network'
      ? ['確認手機網路後再搜尋一次', '按右上角定位按鈕，查目前位置附近', '或點上方快捷地點']
      : ['加上縣市或行政區，例如「新北市板橋車站」', '改用路名、門牌或知名地標', '輸入座標「緯度,經度」，例如 25.0478,121.5170'];
    $('#answer').innerHTML = `<p class="big">${err.kind === 'network' ? '地點搜尋服務暫時無法連線' : `找不到「${esc(t)}」`}</p>
      <ul class="tips">${tips.map((x) => `<li>${x}</li>`).join('')}</ul>`;
  }

  // ---------- 事件 ----------
  renderChips();
  $('#chips').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.clear) { try { localStorage.removeItem(RECENT_KEY); } catch {} renderChips(); return; }
    const p = b.dataset.r != null ? loadRecent()[b.dataset.r] : PLACES[b.dataset.i];
    if (!p) return;
    $('#q').value = ''; setPlace(p.lat, p.lon, p.name);
  });
  $('#locBtn').addEventListener('click', () => { $('#q').value = ''; locate(); });
  $('#searchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = $('#q').value.trim();
    if (!t) return;
    $('#q').blur();
    skeleton('搜尋地點中…');
    try {
      const g = await geocode(t);
      if (g.label) saveRecent({ name: g.label, lat: +g.lat.toFixed(6), lon: +g.lon.toFixed(6) });
      setPlace(g.lat, g.lon, g.label);
    } catch (err) { searchError(t, err); }
  });
  document.querySelector('.radius').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    document.querySelectorAll('.radius button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
    state.radius = Number(b.dataset.r); query();
  });

  detectMode().then((m) => { if (m === 'static') loadIndex().catch(() => {}); });

  // 網址帶座標時直接查（方便分享），否則自動定位
  const sp = new URLSearchParams(location.search);
  if (sp.get('lat') && sp.get('lon')) setPlace(Number(sp.get('lat')), Number(sp.get('lon')), sp.get('q') || '');
  else locate();
})();
