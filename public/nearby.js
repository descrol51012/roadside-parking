// 附近空位計算（瀏覽器與 Node 共用）
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Nearby = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const FAR = 3000; // 範圍內無空位時，最遠找到 3 公里

  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  // 依座標找出要查的縣市（外框加上半徑緩衝，邊界附近可能同時查兩個縣市）
  function citiesForPoint(cities, lat, lon, radius) {
    const pad = radius / 111000;
    return cities.filter(({ bbox: [s, w, n, e] }) => lat >= s - pad && lat <= n + pad && lon >= w - pad && lon <= e + pad);
  }
  // 座標所在的主要縣市：外框實際包含該點者，取面積最小的（臺北市在新北市外框內）
  function primaryOf(cities, lat, lon) {
    const area = ({ bbox: [s, w, n, e] }) => (n - s) * (e - w);
    return cities.filter(({ bbox: [s, w, n, e] }) => lat >= s && lat <= n && lon >= w && lon <= e).sort((a, b) => area(a) - area(b))[0] || null;
  }

  // results: [{ city: 縣市描述, data: { status, level, segments, updatedAt, ... } }]
  function compute(lat, lon, radius, results, allCities) {
    const segments = [], cities = [];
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
    return {
      query: { lat, lon, radius }, generatedAt: new Date().toISOString(), cities,
      primaryCity: (primaryOf(allCities, lat, lon) || {}).key || null,
      summary: {
        free: segments.reduce((n, s) => n + s.freeInRange, 0),
        segments: segments.length, segmentsWithData: segments.filter((s) => s.avail != null).length,
        nearest: nearestAny && nearestAny.dist <= radius ? nearestAny : null,
        nearestBeyond: nearestAny && nearestAny.dist > radius ? nearestAny : null,
      },
      segments,
    };
  }

  return { FAR, haversine, citiesForPoint, primaryOf, compute };
});
