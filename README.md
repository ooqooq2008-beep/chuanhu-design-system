# 川互設計 - 數位管理中心

純前端 + Firebase Firestore 雲端同步的設計公司管理系統，包含**工程報價系統**與**工程帳務中心**兩大模組。

## 功能總覽

### 📋 工程報價系統 ([quotation.html](quotation.html))

- 14 大工程類別的細項報價編輯
- **客戶版／內部版切換**：一鍵隱藏成本欄與毛利資訊
- **自動完成**：輸入工項名稱跳出歷史報價的成本／成數參考
- **Excel 智慧貼上**：直接從 Excel 框選範圍貼上自動轉成報價列
- **匯入舊版 Excel**：批次匯入歷史報價單建立 AI 學習資料庫
- **PDF 匯出**：透過瀏覽器原生列印產生客戶版 PDF（橫式 A4，向量字體清晰）
- **自動雲端儲存**：每改一個欄位即時備份到本機，3 秒後自動同步到雲端
- **未完成草稿還原**：瀏覽器當機或意外關閉後，重新打開自動還原未同步內容
- 監造費（預設 8%）、營業稅（預設 5%）自動計算

### 💰 工程帳務中心 ([accounting.html](accounting.html))

- 多案場現金流總覽（已收 - 已付）
- 業主收款進度追蹤
- 工班發包工項管理 + 付款記錄
- 工班廠商資料庫（含銀行匯款帳戶）
- 已完工／進行中狀態切換
- 即時雲端同步

### 📷 工地照片歸檔 ([photos.html](photos.html))

- 用照片的 GPS 認案子，依「案名／日期」分好資料夾；沒有定位的可整批指定
- 原圖原封不動保存，另存一份加時間、案名、拍攝者的浮水印版
- 工程日誌、照片紀錄 CSV、給業主的 PDF（瀏覽器列印另存）
- 照片只在自己電腦處理，不登入、不連 Firebase、不上傳
- 測試：`node --test tests/*.test.js`

### 📍 平面圖記缺失 ([defects.html](defects.html))

- 放平面圖（PDF 或圖片），點位置記一筆缺失：照片、空間、工項、說明、期限
- 狀態：待改善 → 待複驗 → 已通過，每次改都留時間；可依狀態、空間、工項篩選，點清單會跳到圖上位置
- 業主驗收清單（依空間、有簽名欄）、工班改善通知（依工項）、LINE 文字
- 資料存在該裝置的瀏覽器（IndexedDB），不登入、不連 Firebase、不上傳；靠備份檔換裝置。照片會縮到長邊 1600，原圖請另外留

## 檔案結構

```
工程款項/
├── index.html              入口頁（兩個系統的選擇）
├── quotation.html          報價系統頁面
├── accounting.html         帳務中心頁面
├── assets/
│   ├── firebase-config.js  Firebase 連線設定
│   ├── config.js           公司資訊、預設費率、工程類別
│   ├── quotation.css       報價系統樣式
│   ├── quotation.js        報價系統邏輯
│   ├── accounting.css      帳務中心樣式
│   └── accounting.js       帳務中心邏輯
├── .gitignore
└── README.md               本檔案
```

## 🚀 一鍵上傳到 GitHub（給接手的人）

如果你是第一次拿到這份程式碼、要把它放上自己的 GitHub repository，這裡有個快速腳本可以用：

### 步驟

1. **安裝 Git**（如果還沒裝）
   - 下載：https://git-scm.com/download/win
   - 一路 Next 安裝預設值即可

2. **設定 Git 個人資訊**（只要做一次，第一次裝完 Git 才需要）
   - 開啟 Windows 命令提示字元（cmd），執行：
   ```
   git config --global user.name "你的名字"
   git config --global user.email "你的email@example.com"
   ```

3. **在 GitHub 建立一個「空的」repository**
   - 前往 https://github.com/new
   - 填 repository 名稱（例如 `chuanhu-design-system`）
   - 選 Private 或 Public
   - **不要勾**「Initialize this repository with a README」
   - **不要選**任何 .gitignore 或 license
   - 按 Create repository
   - 複製出現的 HTTPS URL（像 `https://github.com/你的帳號/repo名稱.git`）

4. **執行 `upload-to-github.bat`**
   - 在這個資料夾內找到 `upload-to-github.bat`
   - **雙擊執行**
   - 按提示貼上你剛複製的 URL，按 Enter
   - 第一次會跳出 GitHub 登入視窗：
     - **不能用密碼**（GitHub 已停用密碼認證）
     - 要用 **Personal Access Token (PAT)**：
       - 前往 https://github.com/settings/tokens
       - 點 "Generate new token (classic)"
       - 名稱隨便填，過期時間選 "No expiration" 或 90 天
       - 勾選 "**repo**" 整個 scope
       - 點 Generate，複製出現的 token
       - 在 bat 跳出的登入視窗，密碼欄位**貼這個 token**

5. **看到 SUCCESS** 就完成了，回 GitHub 重新整理頁面，檔案都在了

### 後續更新

之後要更新程式碼，不用再跑這個 bat 了。直接用：
```
git add .
git commit -m "說明你改了什麼"
git push
```

或用 GitHub Desktop / VS Code 內建的 git 介面操作。

---

## 部署

這是純前端靜態網站，**不需要任何 Build 步驟**，直接放上任何 Web 伺服器即可使用。

### 推薦方式

- **Firebase Hosting**（跟 Firestore 同個專案，無縫整合）
- **GitHub Pages**（免費，適合直接從 repo 部署）
- **Vercel / Netlify**（拖資料夾就部署）

### 本機測試

直接用瀏覽器打開 `index.html` 即可，但建議用 Live Server（VS Code 套件）或：

```bash
# Python 內建的簡易 server
python -m http.server 8000
# 開啟 http://localhost:8000
```

不能用 `file://` 直接開啟的原因：Firebase compat SDK 在某些瀏覽器需要 http(s) 環境。

## Firebase 設定

### 1. 連線設定

修改 [assets/firebase-config.js](assets/firebase-config.js) 內 `FIREBASE_CONFIG` 物件，換成你的 Firebase 專案資訊。

### 2. ⚠️ Firestore 安全規則（重要！）

**正式上線前一定要設定 Firestore Security Rules**，否則任何人拿到你的 API Key 都能讀寫資料庫。

開啟 [Firebase Console](https://console.firebase.google.com/) → Firestore Database → 規則，建議從以下三個方向擇一：

#### 方案 A：限制特定 IP（最嚴謹，內部用）

在 Cloud Functions 加 IP 白名單，前端透過 Functions 代理。較複雜，需另外開發。

#### 方案 B：加上登入驗證（推薦）

加入 Firebase Authentication（email/Google 登入），規則設為：

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if request.auth != null;
    }
  }
}
```

前端需另外加登入頁面與 `firebase.auth()` 流程（本專案目前未實作）。

#### 方案 C：開發測試期間使用（短期）

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if request.time < timestamp.date(2026, 12, 31);
    }
  }
}
```

設定一個過期日，到期前都能存取。**過期後會自動鎖死，避免忘記改**。

### 3. 資料結構

#### 報價系統 → `projects` collection

每筆案場一份 document，欄位包含：
- `id` (string)
- `projectName`, `clientName`, `clientPhone`, `docDate`
- `designerName`, `designerPhone`, `companyPhone`, `companyId`
- `projectAddress`, `companyAddress`
- `mgmtFeePct`, `taxPct`, `mgmtFeeRemark`, `taxRemark`
- `grandTotal` (number)
- `items` (array): 工程項目細項
- `summaryRemarks` (array): 總表類別備註

#### 帳務中心 → `appData/engineering_tracker` document

整包資料存在單一 document：
- `projects` (array): 專案清單
- `items` (object): `{ projectId: [items] }`
- `payments` (object): `{ itemId: [payments] }` 工班付款記錄
- `clientPayments` (object): `{ projectId: [payments] }` 業主收款
- `contractors` (array): 工班廠商資料

## 自訂公司資訊

修改 [assets/config.js](assets/config.js) 內 `APP_CONFIG`：

```javascript
window.APP_CONFIG = {
    company: {
        name: '川互設計',
        phone: '(03)-360-4255',
        taxId: '69503772',
        address: '桃園市設計區創意路1號'
    },
    designer: {
        name: '川互設計師',
        phone: '0989-896-296'
    },
    defaults: {
        managementFeePercent: 8,  // 監造費預設百分比
        taxPercent: 5,            // 營業稅預設百分比
        defaultMargin: 1.35       // 預設毛利成數
    },
    categories: [...]  // 14 個工程類別名稱
};
```

> 注意：HTML 內 input 的 `value` 屬性也寫死了部分公司資訊（電話、統編、地址），如要改公司名請同時修改 [quotation.html](quotation.html)。

## PDF 匯出說明

點「📄 下載客戶版 PDF」會跳出**瀏覽器列印對話框**，請：

1. 「目的地」選 **「另存為 PDF」**（Save as PDF）
2. 「頁面方向」維持 **橫向**（CSS 已設定）
3. 在「更多設定」勾選 **「頁首和頁尾」**（顯示頁碼）
4. 在「更多設定」勾選 **「背景圖形」**（紅色小計才會印出）
5. 點「儲存」

文字為向量輸出，無論放多大都不會模糊。

## 技術棧

- 純 HTML / CSS / Vanilla JavaScript（報價系統）
- Vue 3（帳務中心，CDN 載入）
- Firebase Firestore（雲端資料庫）
- xlsx.js（Excel 匯入解析）
- Tailwind CSS（帳務中心樣式，CDN）

## 瀏覽器需求

建議使用最新版 Chrome / Edge。其他瀏覽器：
- Firefox：基本功能正常
- Safari：基本功能正常，但 PDF 列印對話框 UI 不同

## 授權

本專案版權屬於川互設計，未經授權請勿散佈或商業使用。
