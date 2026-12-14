// 產生靜態資料快照（給 GitHub Pages 用）：抓六都資料寫成 <out>/data/*.json
// 用法：node tools/snapshot.js _site
'use strict';
const fs = require('fs');
const path = require('path');
const { CITIES } = require('../lib/cities');

const out = path.resolve(process.argv[2] || '_site');
fs.mkdirSync(path.join(out, 'data'), { recursive: true });
const r6 = (x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x);

(async () => {
  const index = { generatedAt: new Date().toISOString(), cities: [] };
  for (const c of CITIES) {
    let data;
    const t = Date.now();
    try {
      data = await c.load();
    } catch (e) {
      data = { status: e && e.code === 'no_key' ? 'no_key' : 'unreachable', error: String((e && e.message) || e), segments: [] };
    }
    // 縮小檔案：座標取 6 位小數
    for (const s of data.segments || []) {
      s.lat = r6(s.lat); s.lon = r6(s.lon);
      if (s.cells) s.cells = s.cells.map(([a, b, st]) => [r6(a), r6(b), st]);
    }
    fs.writeFileSync(path.join(out, 'data', `${c.key}.json`), JSON.stringify(data));
    const { load, ttl, ...meta } = c;
    index.cities.push({ ...meta, status: data.status, updatedAt: data.updatedAt || null, segments: (data.segments || []).length });
    console.log(`${c.name}\t${data.status}\t${(data.segments || []).length} 路段\t${Date.now() - t}ms${data.error ? '\t' + data.error : ''}`);
  }
  fs.writeFileSync(path.join(out, 'data', 'index.json'), JSON.stringify(index));
})();
