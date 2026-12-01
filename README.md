# bedlet

類似 Padlet 的班級看板：主題由上往下排、貼文可以留言對話、可以貼圖片，平板優先。

- 網站：https://taksito.github.io/bedlet/
- 前端：GitHub Pages（純 HTML / CSS / JavaScript，不需要建置）
- 資料庫與登入：Firebase（專案 `bedlet-fdfc8`，Firestore 位於 asia-east1 台灣，Spark 免費方案）

## 誰可以做什麼

| 身分 | 怎麼進來 | 發文、留言、按讚 | 刪除自己的貼文 |
| --- | --- | --- | --- |
| 老師 | 右上角「學校帳號登入」，用老師的 Google 帳號 | 可以，另外可建看板、主題、隱藏、置頂、刪除 | 可以（任何貼文） |
| 名單核對的學生 | 輸入班級、座號、姓名，要和名單相符 | 可以 | 不行 |
| 學校帳號登入的學生 | 右上角「學校帳號登入」，用學校 Google 帳號（Email 要在名單上） | 可以 | 可以 |
| 新北市 OpenID 登入的學生 | 尚未開放（等教育局核准） | 可以 | 可以 |
| 名單上沒有的人 | — | 只能看 | 不行 |

## 老師怎麼開始

1. 打開網站，按右上角「學校帳號登入」，用老師的 Google 帳號登入。
2. 按「匯入班級名單」，每行貼一位學生：`班級, 座號, 姓名, 學校帳號Email`（Email 可省略；可直接從試算表複製）。有 Email 的學生可以用學校 Google 帳號登入，並刪除自己的貼文。
3. 按「新增看板」，再用「新增主題」建立分區。
4. 把看板網址給學生（可以放在 Google Sites 或 Classroom 上）。

## 新增老師帳號

到 Firebase 控制台 → Firestore → `admins` 集合，新增一份文件，文件 ID 填老師的 Google 帳號 Email，欄位隨意（例如 `role: teacher`）。

## 檔案

- `index.html`、`style.css`、`app.js`：網站
- `firebase-config.js`：Firebase 網頁設定（公開識別碼，不是密碼）
- `firestore.rules`：資料庫安全規則（誰能讀寫什麼）。修改後要貼到 Firebase 控制台 → Firestore → 規則 並發布，或用 `firebase deploy --only firestore:rules`。

## 圖片

平板拍的照片會先在瀏覽器縮到長邊約 1280 像素、約 300 KB，再存進 Firestore。免費額度約 1 GB，大約可存幾千張。之後若不夠，可改存到 Google 雲端硬碟。
