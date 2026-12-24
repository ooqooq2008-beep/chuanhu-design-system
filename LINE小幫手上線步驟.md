# LINE 交辦助理（川互小幫手）上線步驟

規格：專案檔 `handoffs/2b-LINE交辦助理規格書.md`。這是**初版程式，還沒部署、還沒實測**。

## 這版做了什麼
| 功能 | 怎麼運作 | 程式 |
|---|---|---|
| 一句話交辦 → 待辦 | 群組裡 @小幫手，或訊息有「交辦」「待辦」，Claude 解析事項／誰／期限，寫進管理入口跨案待辦（標「AI 草稿」） | `functions/index.js` lineWebhook |
| 照片歸檔 | 群組照片存到 Firebase Storage：`line-photos/案件/日期/時間_傳送人_編號.jpg` | 同上 |
| 收工整理 | 每天 18:00 把各群組當天訊息整理成日誌草稿，在 `line.html` 看過按「存成正式日誌」才進「日誌」頁 | dailyLogDraft |
| 每日重點 | 每天 08:00 推一則今天到期＋逾期待辦給你本人（不推群組） | morningDigest |
| 群組重點提醒（12/24 加） | 每天 18:30 看各群組當天訊息，挑出「等你回、期限、定案、要注意」推給你本人；有人 @你 可選擇馬上提醒（`ALERT_ON_MENTION`，預設關） | groupDigest |
| 管理頁 | `line.html`：待確認交辦、日誌草稿、群組重點、群組 ↔ 案件對照（可逐群組關掉提醒） | `line.html`、`assets/line.js` |

沒做（第二版）：到期在群組追問負責人、影片／檔案歸檔、網頁上看照片縮圖。

## 未確認（先用規格書建議，你改了跟我說）
1. 只處理 @小幫手 或含「交辦」「待辦」的訊息（關鍵字可在 `TASK_KEYWORDS` 改）。
2. 先上線管理入口（PR 1），再上這個；這個分支是從 PR 1 長出來的。
3. 到期追問第二版再做。
4. 記下待辦後要不要在群組回一句「已記下」：預設**不回**（`REPLY_IN_GROUP=false`），避免打擾師傅。
5. 模型預設 `claude-opus-5-5`，可在 `CLAUDE_MODEL` 換；費用沒實測。
6. 多人聊天室（不是群組的那種）先不處理。
7. LINE 那邊照片保存多久沒查到，所以收到就馬上存。
8. 群組重點只看「小幫手被加進群組之後」的訊息，以前的聊天紀錄讀不到；要看舊紀錄，用 LINE「傳送聊天記錄」匯出 txt 丟給 Claude 看。
9. 「@你」的判斷要你的 LINE ID（`OWNER_LINE_USER_ID`）設好才有效；名字用 `OWNER_NAME`（預設「家信」）。

## 上線前你要做的事（照順序）
1. **先把 PR 1（登入＋管理入口）上線**，照 `上線步驟.md`。
2. **LINE Developers**（https://developers.line.biz/console/）：建立 Provider → 建立 Messaging API channel（會一起建好官方帳號「川互小幫手」）。
   - Messaging API 分頁：開「Allow bot to join group chats」；「Auto-reply messages」「Greeting messages」關掉。
   - 記下 **Channel secret**（Basic settings 分頁）和 **Channel access token**（Messaging API 分頁按 Issue）。
3. **Firebase**：專案 `yoder-design-quote` 升級 Blaze（用多少付多少），建議同時設預算提醒（例如每月 NT$300）。
4. **Claude API 金鑰**：到 https://platform.claude.com 申請（跟 Claude 訂閱分開計費）。
5. **電腦上裝 Firebase CLI 並部署**（這步要在你電腦上跑，或叫 Claude 開遠端協助一起做）：
   ```
   cd functions && npm install && npm test
   firebase functions:secrets:set LINE_CHANNEL_SECRET
   firebase functions:secrets:set LINE_CHANNEL_ACCESS_TOKEN
   firebase functions:secrets:set ANTHROPIC_API_KEY
   cp .env.example .env    # 先不用填 OWNER_LINE_USER_ID
   firebase deploy --only functions:line-assistant
   ```
6. 部署完會印出 lineWebhook 網址（`https://asia-east1-yoder-design-quote.cloudfunctions.net/lineWebhook`）→ 貼到 LINE Developers「Webhook URL」→ 按 Verify → 開「Use webhook」。
7. 手機加「川互小幫手」好友，私訊「我的ID」→ 把回覆的 ID 填進 `functions/.env` 的 `OWNER_LINE_USER_ID` → 再部署一次。
8. **先建一個測試群組**（你＋小幫手＋另一支手機），試 2 週只看交辦解析準不準：
   - 打「@川互小幫手 阿明明天打壓」→ 管理入口跨案待辦、`line.html`「待確認」要出現。
   - 傳一張照片 → Firebase 主控台 Storage `line-photos/` 要有檔案。
   - 隔天 08:00 收到待辦重點；18:00 後 `line.html`「日誌草稿」有東西。
9. 真的加進工地群組前，在群組公告：「本群組有工作紀錄小幫手，訊息與照片會存檔作工程紀錄。」

## 資料放在哪（Firestore）
- `line_groups`：群組名稱、對應案件
- `line_messages`：每則訊息（文字原文、照片路徑），收工整理用
- `line_log_drafts`：日誌草稿；轉正式後 `status=accepted`
- `line_digests`：每天早上推過的待辦重點
- `line_group_digests`：每天傍晚的群組重點
- 交辦直接寫 `portal_tasks`（多 `aiDraft`、`lineText` 欄位）；正式日誌寫 `portal_logs`

雲端函式用管理員權限寫資料，不受 `firestore.rules` 限制；網頁端照原本規則（登入的人才能讀寫），**規則不用改**。
Storage 沒有開放網頁讀取，照片目前要到 Firebase 主控台看。

## 費用（12 月查到的，未實測）
- LINE 輕用量 NT$0：每月 200 則主動推播，我們每天早上 1 則＋傍晚 1 則給你＝約 60 則；群組回覆不算則數。開 `ALERT_ON_MENTION` 的話每次 @你 都多 1 則，要留意。
- Firebase Blaze：小量使用預期在免費額度內，未確認。
- Claude API：只送觸發交辦的那一句＋每天收工、傍晚重點各每群組一次，實際金額要試跑後看帳單。

## 安全
- 只用官方帳號＋Messaging API，不碰個人 LINE。
- webhook 會驗 LINE 簽章，不是 LINE 送來的請求一律擋掉。
- 金鑰全放 Firebase 祕密設定，不在程式碼裡。
- 所有 AI 產出（待辦、日誌、業主回報稿）都是草稿，業主回報稿不會自動傳給業主。
