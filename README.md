# 顧客意見回饋系統

給顧客填的意見回饋單 + 給你們看的私密後台。資料存在 PostgreSQL 資料庫。

## 檔案結構

```
feedback-app/
├── server.js          後端主程式(表單送出、後台API)
├── db.js              資料庫存取邏輯(所有SQL查詢都在這裡)
├── generate-hash.js   設定後台密碼用的小工具
├── package.json       套件清單
├── .env.example       環境變數範例(要複製成 .env)
└── public/
    ├── index.html      顧客填寫的頁面(首頁)
    ├── admin.html      後台頁面(網址是 /admin.html)
    └── style.css        共用樣式
```

## 功能

- 星等(1~5顆星)、意見類型、意見內容(限200字)三個欄位,少填會擋下來並提示
- 15分鐘內同一個人最多送出5次,防止惡意灌爆
- 意見內容有隱藏欄位防機器人自動送出
- 後台密碼用雜湊值儲存,不是明碼;登入15分鐘內最多試5次,防止被暴力猜密碼
- 後台登入用 httpOnly Cookie(JavaScript讀不到,較能抵禦XSS竊取),採「滑動式過期」:
  只要在後台持續有操作(標記已讀、匯出等),就不會被登出;連續4小時完全沒有動作才會自動登出
- 後台可以看到每筆意見的時間、標記已讀/未讀、平均星等、依類型統計、匯出成CSV
- 資料存在 PostgreSQL,伺服器重啟或重新部署都不會遺失

## 本機測試

1. 安裝套件:
   ```
   npm install
   ```
2. 準備一組PostgreSQL資料庫。最簡單的方式是先直接用Render申請一組(見下方「部署到Render」的步驟1),申請完會拿到一組連線字串。
3. 設定後台密碼,例如密碼是 `abc123`:
   ```
   node generate-hash.js abc123
   ```
   會印出一長串文字,複製起來。
4. 複製 `.env.example` 成 `.env`:
   - `ADMIN_PASSWORD_HASH=` 貼上剛剛產生的雜湊值
   - `DATABASE_URL=` 貼上PostgreSQL的連線字串
5. 啟動伺服器:
   ```
   npm start
   ```
   第一次啟動時,程式會自動建立需要的資料表,不用手動建表。
6. 瀏覽器打開 `http://localhost:3000` 是顧客表單,
   `http://localhost:3000/admin.html` 是後台,密碼就是你剛剛設定的那組(例如 `abc123`,不是雜湊值)。

## 部署到 Render

1. **先申請資料庫**:Render 主控台 → New → PostgreSQL,建立完成後,進到這個資料庫的頁面,
   複製「Internal Database URL」(如果App跟資料庫都在Render上,用Internal這組連線速度快、也不用額外設定)。
2. 把這個資料夾推到 GitHub 的一個新 repo。
3. Render 上新增一個 Web Service,連到這個 repo。
4. Build Command 填 `npm install`,Start Command 填 `npm start`。
5. 在 Render 的 Environment 分頁,新增環境變數:
   - `ADMIN_PASSWORD_HASH`:貼上你用 `generate-hash.js` 產生的雜湊值
   - `DATABASE_URL`:貼上步驟1複製的資料庫連線字串
6. 部署完成後,`你的網址/admin.html` 就是後台。

## 之後想改的地方

- 意見類型的選項在 `server.js` 的 `ALLOWED_TYPES` 和兩個 html 檔裡的選項要一起改,才會一致。
- 字數上限在 `server.js` 的 `MAX_MESSAGE_LENGTH`,以及 `index.html` 裡 textarea 的 `maxlength`。
- 後台自動登出的時間長度在 `server.js` 的 `SESSION_IDLE_TIMEOUT`(目前是4小時沒動作才登出)。
- 伺服器如果重新啟動(例如Render重新部署),所有人的後台登入狀態都會被清空,需要重新輸入密碼。
  這個跟資料庫無關,是正常、預期中的行為。
- 所有SQL查詢都集中在 `db.js`,以後想加欄位或改查詢邏輯,只需要改這一個檔案。

## 關於這次的資料庫測試

我的開發環境沒有網路,沒辦法直接連線測試真正的PostgreSQL,所以這次是用Node內建的SQLite
模擬資料庫行為,驗證了`db.js`和`server.js`的程式邏輯(新增、查詢排序、切換已讀、CSV匯出)都正確。
但`db.js`裡寫的是標準、正確的PostgreSQL語法,沒有因為測試而做任何調整。

等你申請好Render的PostgreSQL、本機`.env`也設定好連線字串之後,如果啟動時出現連線錯誤,
把錯誤訊息貼給我,我可以幫你一起排查。
