# 路邊停車格查詢

手機優先的路邊**汽車**停車格空位查詢。打開就自動定位，直接告訴你：附近 300m／500m／1km 內有幾格空位、最近的空位在哪條路、距離多遠，並提供一鍵 Google Maps 導航。開啟期間每分鐘自動更新。

![新北市](docs/screenshots/newtaipei.png)

## 快速開始

```bash
# Node.js 18 以上，不需要安裝任何套件
cp .env.example .env    # 若要桃園市，填入 TDX 金鑰
node server.js          # http://localhost:3000
```

> 若環境變數有設定 TDX 金鑰：`TDX_CLIENT_ID=... TDX_CLIENT_SECRET=... node server.js`
> 位在需要 HTTPS Proxy 的網路：Node 22.21 以上加 `NODE_USE_ENV_PROXY=1`。

瀏覽器定位需要 **HTTPS**（localhost 除外）。部署到 Render、Fly.io、Railway、GCP Cloud Run 或自有主機（Nginx 反向代理＋憑證）皆可。
**建議部署在臺灣境內的主機**：臺中市、高雄市政府站台會阻擋部分境外 IP。

## 部署上線（讓手機直接用）

### 方式零：GitHub Pages（免費、不用另外開主機）

`.github/workflows/pages.yml` 每 5 分鐘抓一次六都資料存成 `data/*.json`，連同前端發布到 GitHub Pages；手機開 `https://<帳號>.github.io/roadside-parking/` 即可，前端在瀏覽器內算附近空位。

1. repo 需為 **Public**（免費帳號的 Pages 只支援公開 repo；公開 repo 的 Actions 不計分鐘數）。
2. Settings → Secrets and variables → Actions → 新增 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`。
3. Settings → Pages → Source 選 **GitHub Actions**。
4. Actions 分頁手動執行一次「更新停車資料並發布」。

限制：GitHub 內建排程**不保證執行**（實測上線後 2 小時內一次都沒觸發），超過 30 分鐘沒更新時畫面會提示。

**建議加外部排程，讓更新穩定在每 5 分鐘：**
1. GitHub → Settings（個人）→ Developer settings → Personal access tokens → Fine-grained tokens → Generate：Repository access 只選本 repo，Permissions → Actions 設 **Read and write**，其餘不給。
2. 到 [cron-job.org](https://cron-job.org)（免費）建立排程：每 5 分鐘，
   - URL：`https://api.github.com/repos/descrol51012/roadside-parking/actions/workflows/pages.yml/dispatches`
   - Method：`POST`
   - Headers：`Authorization: Bearer <剛建立的 token>`、`Accept: application/vnd.github+json`
   - Body：`{"ref":"main"}`
3. 儲存後看 GitHub Actions 分頁是否每 5 分鐘出現一次 `workflow_dispatch` 執行。

要每分鐘更新請用下方有後端的方式。

### 方式一：Render 一鍵部署（免費、最快）

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/descrol51012/roadside-parking)

1. 點上面按鈕，用 GitHub 帳號登入 Render，授權讀取此 repo。
2. 畫面會要求填 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`（TDX 會員中心「API金鑰內容」那兩個值）。
3. 按 Apply，約 1–2 分鐘後得到 `https://roadside-parking-xxxx.onrender.com`，手機直接開即可（HTTPS，可定位）。

免費方案閒置 15 分鐘會休眠，下次開啟要等約 30–60 秒喚醒；要常駐可升級付費方案。

### 方式二：Google Cloud Run（臺灣機房 asia-east1，臺中／高雄官方站台較不會擋）

```bash
gcloud run deploy roadside-parking --source . --region asia-east1 --allow-unauthenticated \
  --set-env-vars TDX_CLIENT_ID=你的ClientId,TDX_CLIENT_SECRET=你的ClientSecret
```

### 方式三：任何支援 Docker 的主機

```bash
docker build -t roadside-parking .
docker run -p 8080:8080 -e TDX_CLIENT_ID=... -e TDX_CLIENT_SECRET=... roadside-parking
```
前面加 Nginx／Caddy 提供 HTTPS（瀏覽器定位需要 HTTPS）。健康檢查路徑：`/healthz`。

## 資料來源與更新頻率

| 縣市 | 來源 | 粒度 | 更新頻率 | 本服務快取 |
|---|---|---|---|---|
| 臺北市 | 停管處「北市好停車」路邊即時資料 `TCMSV_roadquery.xml`＋data.taipei「臺北市路邊停車格位」圖層（取座標） | 逐格（感測格位）；無感測時用官方路段剩餘數 | 約每 5 分鐘（實測路段更新時間以 5 分鐘遞進） | 60 秒 |
| 新北市 | 新北市政府交通局「新北市路邊停車空位查詢」 | 逐格 | 每 2 分鐘 | 120 秒 |
| 桃園市 | 交通部 TDX「路邊停車路段剩餘位動態資料」 | **路段級**（畫面標示） | 來源約每 5 分鐘（TDX `SrcUpdateInterval`=300 秒） | 60 秒 |
| 臺中市 | 臺中市政府交通局「臺中市路邊剩餘車位」；連不上時改用 TDX 路段級 | 逐格 | 每 10 分鐘 | 180 秒 |
| 臺南市 | 臺南市停車資訊網 API（智慧停車路段 `typeId=5`） | **路段級**（地磁偵測） | 約 1–10 分鐘 | 60 秒 |
| 高雄市 | 交通部 TDX「路邊停車路段剩餘位動態資料」（智慧路邊停車格）；TDX 無資料時只提供官方「高雄市公有停車場服務網」入口 | **路段級** | 即時推送（實測與 TDX 更新時間相差約 30 秒） | 60 秒 |

### 誠實原則（程式實作方式）

- 只有狀態**明確為空**的格位才算空位：臺北 `cellStatus=2`、新北 `parkingstatus=2`、臺中 `status=0`。故障、無感測器、未知一律不算。
- 只計一般汽車格（不含身障、卸貨、接送區、大型車、時段性禁停）。
- 縣市資料連不上或沒有金鑰時，畫面顯示「沒有可用的即時空位資料」並附官方入口，不會顯示 0 格或推估數字。
- 路段級資料（桃園、臺南、TDX 備援）在畫面上標「路段級」，導航目標是路段代表點，不是某一格。
- 更新失敗時沿用上一次成功資料，並標示資料時間。

### 臺北市座標索引

即時檔只有路段代碼與格位編號，沒有座標。`data/taipei_geo.json` 由 data.taipei SHP 圖層產生（以 `rdcode` 對 `roadSegID`），建議每月重建：

```bash
pip install pyshp pyproj
# 下載 https://data.taipei/dataset/detail?id=5a911ea5-1694-4301-808e-e1780d971611 的 SHP 並解壓縮
python3 tools/build_taipei_geo.py <解壓後的 shp 路徑(不含副檔名)> data/taipei_geo.json
```

## API

- `GET /api/nearby?lat=25.0118&lon=121.4652&r=500` → 結論（`summary`）、各縣市資料狀態（`cities`）、路段清單（`segments`，有空位優先）
- `GET /api/sources` → 各縣市來源與更新頻率

## 架構

```
server.js          HTTP 伺服器、彙整、距離計算、快取
lib/cities.js      六都資料介接（各縣市一個 loader）
lib/tdx.js         TDX OAuth（client credentials）與路段資料
lib/util.js        距離、時間、逐格彙整工具
public/            前端（原生 JS＋Leaflet；地圖載入失敗時清單照常）
tools/             臺北座標索引建置腳本
```

地圖底圖使用 OpenStreetMap 圖磚、地點搜尋使用 OpenStreetMap Nominatim；正式大量使用請改用自有圖磚／地理編碼服務。

## 已知限制

- 臺北市即時檔只涵蓋「目前收費中」且有資料的路段，夜間與假日路段數會明顯變少。
- 臺北市 `cellStatus` 代碼含義（1 有車、2 空位）官方說明未公開於資料集頁面，依實際資料與社群整理判讀。
- 收費中判斷：新北市用官方 `isnowcash`；臺北、臺南依收費時段推算（未含星期別與國定假日）。
- 高雄市查無官方公開的逐格即時 API，改用 TDX 路段級資料。
- TDX `ChargeStatus` 實測與收費時段不符（週日凌晨仍回「收費」），因此不採用，改以費率說明呈現。
- TDX 免費方案有呼叫頻率上限，程式已排隊並在 429 時退避重試。

### Render 自動部署（Deploy Hook）

Render 後台的 Auto-Deploy 在本專案沒有生效，改由 GitHub Actions（`.github/workflows/render-deploy.yml`）在 main 有新 commit 時呼叫 Render Deploy Hook，並輪詢 `/healthz` 確認線上 commit 已更新（最多 15 分鐘）。

設定一次即可：
1. Render → roadside-parking → Settings → **Deploy Hook**，複製網址（這個網址等同部署權限，不要公開）。
2. GitHub → repo → Settings → Secrets and variables → Actions → **New repository secret**，名稱 `RENDER_DEPLOY_HOOK`，值貼上網址。
3. GitHub → Actions → **Deploy to Render** → Run workflow，看到「✅ 已上線」即完成。

## 更新紀錄

- 2026-12-22：快取改為「過期先回舊資料、背景更新」，臺北快取過期後查詢約 14 秒 → 3 秒。
- 2026-12-23：**(a) 加入主畫面 App 化**：Web App Manifest、App 圖示（含 maskable）、iOS apple-touch-icon，「加入主畫面」後以全螢幕開啟、名稱「找車位」。另修正：來源暫時回傳空資料（TDX 高雄偶發）時，30 分鐘內沿用上一份成功資料並標示，不再閃成「無資料」。
- 2026-12-24：**(b) 清單與地圖連動**：點路段卡片 → 地圖移到該標記並開啟彈出視窗；點地圖標記 → 清單標示並捲動到該路段。每分鐘自動更新時保留目前的地圖位置與已開啟的彈出視窗。
- 2026-12-25：**(c) 只看有空位**切換（記住上次選擇，地圖標記同步篩選），以及每分鐘更新後空位增減 ↑↓ 提示。畫面精進：修正「路段級」標籤變成整條紫色長條的錯誤；結論卡改成「地點與範圍」小字＋大數字空位；資料時間精簡為一行；快捷地點列右側漸層提示可左右滑；按鈕加高到 36px；收費說明最多兩行並把「收費中」放最前。伺服器：最近 6 小時查過的縣市每 4 分鐘背景更新，減少首查等待。
- 2026-12-26：**(d) 地點搜尋體驗**：最近搜尋紀錄（只存在本機瀏覽器，最多 5 筆，顯示在快捷地點前，可一鍵清除）；搜尋失敗時區分「找不到地點」與「搜尋服務連不上」並給具體建議；「台／臺」寫法自動互換再試；查詢點不在六都時明確說明。畫面精進：清單卡片改為導航按鈕放右下、空位數改「6 / 25 格」單行，卡片高度約減少 1/4；修正資料時間行開頭多出分隔線。
- 2026-12-27：**(e) 深色模式**：跟隨手機系統設定自動切換；文字、空位數字、地圖標記對比皆 ≥ 4.5:1（灰色「未知」標記加深以符合標準）；地圖底圖略降亮度。修正：來源連續失敗時，最多只沿用 30 分鐘內的舊資料，超過就照實顯示無法連線（12/27 發現高雄 TDX 持續 HTTP 429，畫面顯示前一天 11:55 的資料卻只標「11:55」）；不是今天的資料時間一律加上日期。
- 2026-12-29：**(f) 載入中畫面與下拉重新整理**：查詢時顯示骨架畫面（結論卡與清單的灰色預留區塊，深色模式同樣適用；系統設定減少動態時不閃動），地圖先移到查詢點；在頁面最上方往下拉放開即更新（在地圖上拖曳、或頁面已往下捲時不會觸發）；結論卡右下「↻ N 秒後更新」顯示下次自動更新倒數，點一下立即更新。
- 2026-12-29：新增 GitHub Actions「Deploy to Render」，以 Deploy Hook 取代未生效的 Render Auto-Deploy，並自動確認線上版本。
