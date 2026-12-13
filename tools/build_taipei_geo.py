"""
建立臺北市路邊停車格座標索引（每月重跑一次即可）。

即時檔 TCMSV_roadquery.xml 只有路段代碼(roadSegID)與格位編號(psId)、沒有座標；
座標取自 data.taipei「臺北市路邊停車格位」SHP（TWD97 TM2），以 rdcode 對 roadSegID。
SHP 沒填 rdcode 的格位，若其路名在 SHP 中只對應到唯一一個 rdcode，則以路名補掛。
只收汽車類格位（機車格不收）。

用法：python3 tools/build_taipei_geo.py <shp 檔路徑(不含副檔名)> data/taipei_geo.json
需求：pip install pyshp pyproj
"""
import json, sys
from collections import defaultdict
import shapefile
from pyproj import Transformer

src, out = sys.argv[1], sys.argv[2]
tf = Transformer.from_crs("EPSG:3826", "EPSG:4326", always_xy=True)
r = shapefile.Reader(src, encoding="utf-8")
names = [f[0] for f in r.fields[1:]]
ix = {n: i for i, n in enumerate(names)}
CAR = {"01"}  # pktype 01 = 小型車；其餘(身障/裝卸等)不計入一般可停空位

segs = defaultdict(lambda: {"name": "", "area": "", "cells": {}, "xs": [], "ys": []})
name2rd = defaultdict(set)
pending = []
for sr in r.iterShapeRecords():
    rec = sr.record
    if str(rec[ix["pktype"]]).strip() not in CAR:
        continue
    bb = sr.shape.bbox if sr.shape.shapeType != 1 else None
    if sr.shape.shapeType == 0:
        continue
    if bb:
        x, y = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
    else:
        x, y = sr.shape.points[0]
    rd = str(rec[ix["rdcode"]]).strip()
    road = str(rec[ix["roadname"]]).strip() or str(rec[ix["pkroad"]]).strip()
    pkid = str(rec[ix["pkid"]]).strip()
    area = str(rec[ix["area_name"]]).strip()
    if rd:
        name2rd[road].add(rd)
        pending.append((rd, road, area, pkid, x, y))
    else:
        pending.append((None, road, area, pkid, x, y))

for rd, road, area, pkid, x, y in pending:
    if not rd:
        c = name2rd.get(road)
        if not c or len(c) != 1:
            continue
        rd = next(iter(c))
    s = segs[rd]
    s["name"] = s["name"] or road
    s["area"] = s["area"] or area
    lon, lat = tf.transform(x, y)
    s["xs"].append(lon); s["ys"].append(lat)
    if pkid and pkid not in s["cells"]:
        s["cells"][pkid] = [round(lat, 6), round(lon, 6)]

res = {}
for rd, s in segs.items():
    if not s["xs"]:
        continue
    res[rd] = {
        "n": s["name"], "a": s["area"],
        "c": [round(sum(s["ys"]) / len(s["ys"]), 6), round(sum(s["xs"]) / len(s["xs"]), 6)],
        "p": s["cells"],
    }
json.dump(res, open(out, "w"), ensure_ascii=False, separators=(",", ":"))
print("segments", len(res), "cells", sum(len(v["p"]) for v in res.values()))
