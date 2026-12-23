## 崇光中學課表查詢系統

使用崇光中學課表查詢網頁作為資料來源，來自欣河系統。

網站：<https://classtable-api.ctze.workers.dev>

---

### API 使用說明

Base URL: `https://classtable-api.ctze.workers.dev`

#### 端點列表

| 方法 | 路徑 | 說明 |
|------|------|------|
| GET | `/api/bootstrap?term=` | 一次取得以下所有清單與目前週次 `currentWeek` |
| GET | `/api/terms` | 取得學期列表 |
| GET | `/api/classes?term=` | 取得該學期所有班級 |
| GET | `/api/teachers?term=` | 取得該學期所有教師 |
| GET | `/api/rooms?term=` | 取得該學期所有教室 |
| GET | `/api/weeks?term=` | 取得該學期所有週次 |
| GET | `/api/timetable` | 取得課表資料 |
| GET | `/api/health` | 健康檢查 |

`term` 一律可省略，省略時使用學校目前的學期。

#### 參數說明

`/api/timetable` 參數：
- `type` - 查詢類型：`class`（班級）、`teacher`（教師）、`room`（教室）
- `code` - 代碼，例如班級代碼 `101`
- `term` - 學期（選填），例如 `114,2`（114學年第2學期）
- `week` - 週次（選填），例如 `8`（第8週）

#### 使用範例

```bash
# 取得學期列表
curl "https://classtable-api.ctze.workers.dev/api/terms"

# 取得 114 學年第 2 學期班級列表
curl "https://classtable-api.ctze.workers.dev/api/classes?term=114,2"

# 取得 101 班目前學期的課表
curl "https://classtable-api.ctze.workers.dev/api/timetable?type=class&code=101"

# 取得 101 班第 8 週課表
curl "https://classtable-api.ctze.workers.dev/api/timetable?type=class&code=101&term=114,2&week=8"

# 以教師查詢課表
curl "https://classtable-api.ctze.workers.dev/api/timetable?type=teacher&code=209&term=114,2"
```

#### 回應格式

```json
{
  "title": "114學年第2學期　高一甲 班級課表",
  "term": "114,2",
  "type": "class",
  "code": "101",
  "days": ["一", "二", "三", "四", "五", "六"],
  "periods": [
    { "name": "早自習", "time": "07:30-07:50", "section": "morning" },
    { "name": "第一節", "time": "08:00-08:45", "section": "morning" }
  ],
  "schedule": [
    {
      "period": 1,
      "day": 0,
      "courses": [
        { "name": "英語文", "class": null, "teacher": "王大明", "room": "語言教室", "weekType": "單週" }
      ]
    }
  ],
  "updatedAt": "2026-12-22T04:00:00.000Z",
  "stale": false
}
```

- 同一門課有多位教師或班級時以「、」分隔。
- `weekType` 為 `單週`、`雙週` 或 `null`。
- `updatedAt` 是從學校網站讀取的時間。`stale: true` 表示這是先前儲存的資料，伺服器正在背景更新，或學校網站暫時無法連線。
- 錯誤時回傳 `{ "error": "說明" }`：`400` 參數錯誤、`404` 查無資料、`502` 學校網站無法連線且沒有儲存的資料。

#### CORS

所有端點皆支援跨域請求（CORS），可直接在前端 JavaScript 中使用。

---

### 運作方式

- `worker/public/`：靜態頁面，由 Cloudflare 直接提供。
- `worker/src/`：處理 `/api` 的 Worker。

| 檔案 | 用途 |
|------|------|
| `index.ts` | 路由與各端點 |
| `timetable.ts`、`cache.ts` | 課表資料與快取（記憶體 → D1 → 學校網站） |
| `source.ts`、`parse.ts` | 讀取並解析學校網站 |
| `notify.ts`、`email.ts` | 每日與每週課表通知 |
| `auth.ts`、`db.ts` | 登入與資料庫 |
| `csn.ts` | 學生系統入口 |

學校網站每頁需要 2–3 秒，因此讀過的資料都會存進 D1：課表 15 分鐘內、清單 1 小時內直接使用；之後七天內先回傳儲存的資料並在背景更新；學校網站無法連線時則一律使用儲存的資料。

通知在台北時間 05:30 寄出，05:50 再執行一次，只補寄先前失敗的部分。

### 開發

```bash
cd worker
npm install
npm run dev     # 本機執行（需要 .dev.vars，內容見下方）
npm run check   # 型別與語法檢查
npm test        # 測試
```

`.dev.vars`：

```
JWT_SECRET=任意字串
SMTP_EMAIL=寄件用的 Gmail
SMTP_PASSWORD=Gmail 應用程式密碼
```

### 部署

```bash
cd worker
npm run deploy  # 檢查、測試、更新資料庫結構，然後部署
```

請從這個 repo 部署，不要在 Cloudflare 後台直接修改程式碼，否則下次部署會蓋掉後台的修改。
