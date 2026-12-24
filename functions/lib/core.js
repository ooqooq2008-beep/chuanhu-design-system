// LINE 交辦助理：不碰網路、不碰資料庫的純邏輯，方便單獨測試。
'use strict';

const crypto = require('crypto');

// ---------- 時間（一律用台灣時間） ----------
const TZ = 'Asia/Taipei';

// 回傳 { date: 'YYYY-MM-DD', time: 'HH:mm', md: 'M/D' }
function taipeiParts(ms) {
    const d = new Date(ms + 8 * 3600 * 1000); // 台灣沒有日光節約，固定 +8
    const p = (n) => String(n).padStart(2, '0');
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
    return {
        date: y + '-' + p(m) + '-' + p(day),
        time: p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()),
        md: m + '/' + day,
        hhmmss: p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds())
    };
}

function addDays(ymd, n) {
    const d = new Date(ymd + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
function weekdayOf(ymd) {
    return WEEKDAYS[new Date(ymd + 'T00:00:00Z').getUTCDay()];
}

// ---------- LINE webhook ----------
// LINE 用 channel secret 對「原始 body」做 HMAC-SHA256，base64 後放在 x-line-signature
function verifySignature(rawBody, signature, channelSecret) {
    if (!signature || !channelSecret || rawBody == null) return false;
    const expected = crypto.createHmac('sha256', channelSecret).update(rawBody).digest('base64');
    const a = Buffer.from(expected), b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const DEFAULT_KEYWORDS = ['交辦', '待辦'];

// 規格書第一版：只處理 @小幫手 或含關鍵字的訊息（未確認：家信還沒最後決定，先照建議）
function isTaskTrigger(message, keywords) {
    if (!message || message.type !== 'text') return false;
    const mentionees = (message.mention && message.mention.mentionees) || [];
    if (mentionees.some(m => m.isSelf === true)) return true;
    const text = message.text || '';
    return (keywords || DEFAULT_KEYWORDS).some(k => k && text.includes(k));
}

// 訊息有沒有 @ 到家信本人（LINE 只有在對方有 userId 時才會帶）
function mentionsUser(message, userId) {
    if (!userId || !message || message.type !== 'text') return false;
    return ((message.mention && message.mention.mentionees) || []).some(m => m.userId === userId);
}

// 把 @小幫手 那段拿掉（用 LINE 給的 index/length，不靠猜名稱）
function stripSelfMention(message) {
    const text = message.text || '';
    const self = ((message.mention && message.mention.mentionees) || [])
        .filter(m => m.isSelf === true)
        .sort((x, y) => y.index - x.index);
    let out = text;
    self.forEach(m => { out = out.slice(0, m.index) + out.slice(m.index + m.length); });
    return out.replace(/\s+/g, ' ').trim();
}

// ---------- 照片路徑：案件／日期／時間_傳送人.jpg ----------
function safeName(s) {
    return String(s || '未知').replace(/[\\/:*?"<>|#\[\]\s]+/g, '_').slice(0, 40) || '未知';
}
function photoPath({ caseId, groupId, ms, senderName, messageId, ext }) {
    const t = taipeiParts(ms);
    const folder = caseId ? safeName(caseId) : '未對應案件_' + safeName(groupId);
    // 加 messageId 尾碼，同一秒多張照片不會互相覆蓋
    return 'line-photos/' + folder + '/' + t.date + '/' + t.hhmmss + '_' + safeName(senderName) + '_' + String(messageId).slice(-6) + '.' + (ext || 'jpg');
}

// ---------- 交辦解析 ----------
const TASK_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['tasks'],
    properties: {
        tasks: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['title', 'owner', 'due', 'uncertain'],
                properties: {
                    title: { type: 'string', description: '要做的事，一句話' },
                    owner: { type: 'string', description: '負責人；看不出來留空字串' },
                    due: { type: 'string', description: 'YYYY-MM-DD；沒有期限留空字串' },
                    uncertain: { type: 'string', description: '不確定的地方；沒有留空字串' }
                }
            }
        }
    }
};

function taskSystemPrompt() {
    return [
        '你是室內設計工作室「川互設計」的工地交辦助理。',
        '使用者會給你一則工地 LINE 群組訊息，請判斷裡面有沒有交辦事項，整理成待辦。',
        '規則：',
        '- 只寫訊息裡看得到的事，不要補充、不要猜。',
        '- 一則訊息可能有 0 到多件事；純聊天、打招呼、回覆「好」「收到」就回空陣列。',
        '- owner：訊息裡指定誰做就寫誰（例「阿明」「水電」）；說「我」或沒指定且是交辦人自己要做，寫傳送人名字；完全看不出來留空。',
        '- due：把「今天、明天、後天、週五、12/20」換成 YYYY-MM-DD，用給你的今天日期推算；「這週」「月底」這種模糊的留空，並在 uncertain 寫原文。',
        '- title 用台灣工地用語，簡短，例「主臥冷氣排水管位置回覆業主」。',
        '- 業主姓名、地址、電話不要寫進 title。'
    ].join('\n');
}

function taskUserPrompt({ text, senderName, groupName, caseName, date }) {
    return [
        '今天：' + date + '（星期' + weekdayOf(date) + '）',
        '群組：' + (groupName || '未知'),
        '案件：' + (caseName || '未對應'),
        '傳送人：' + (senderName || '未知'),
        '訊息：' + text
    ].join('\n');
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
// AI 回來的東西一律再檢查一次，格式不對就丟掉或清空，不讓髒資料進待辦
function normalizeTasks(parsed) {
    const arr = parsed && Array.isArray(parsed.tasks) ? parsed.tasks : [];
    return arr
        .map(t => ({
            title: String((t && t.title) || '').trim().slice(0, 200),
            owner: String((t && t.owner) || '').trim().slice(0, 40),
            due: YMD.test(String((t && t.due) || '')) ? t.due : '',
            uncertain: String((t && t.uncertain) || '').trim().slice(0, 200)
        }))
        .filter(t => t.title)
        .slice(0, 10);
}

// 來源記「LINE 某群組 12/18 17:10 阿明」
function taskSource({ groupName, ms, senderName }) {
    const t = taipeiParts(ms);
    return 'LINE ' + (groupName || '群組') + ' ' + t.md + ' ' + t.time + ' ' + (senderName || '');
}

// ---------- 收工整理（日誌草稿） ----------
// 欄位跟管理入口「日誌」頁的 LOG_FIELDS 一樣，存成正式日誌時可以直接用
const LOG_KEYS = ['crew', 'done', 'doing', 'problems', 'materials', 'changes', 'photos', 'plan'];
const strArr = { type: 'array', items: { type: 'string' } };
const LOG_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['weather', ...LOG_KEYS, 'ownerReport', 'todos', 'missed'],
    properties: {
        weather: { type: 'string' },
        crew: strArr, done: strArr, doing: strArr, problems: strArr,
        materials: strArr, changes: strArr, photos: strArr, plan: strArr,
        ownerReport: { type: 'string' },
        todos: {
            type: 'array',
            items: {
                type: 'object', additionalProperties: false,
                required: ['title', 'owner', 'due'],
                properties: { title: { type: 'string' }, owner: { type: 'string' }, due: { type: 'string' } }
            }
        },
        missed: strArr
    }
};

function logSystemPrompt() {
    return [
        '你是川互設計的工地祕書。下面是某個工地 LINE 群組今天的訊息（含照片清單），請整理成工程日誌草稿。',
        '繁體中文、台灣工地用語。只寫訊息裡看得到的事，看不出來寫「未確認」或留空陣列。',
        '- crew：一行一筆「工種／人數／廠商」',
        '- done、doing：一行一筆「（工種）項目，位置／狀況」',
        '- problems：「問題｜原因｜處理方式｜誰負責」',
        '- photos：「照片檔名 → 位置／工種／說明」，看不出來就寫「未確認」',
        '- ownerReport：業主回報稿（LINE 用，5–8 行），今天完成 → 明天要做 → 需要業主確認；不寫內部問題；業主姓名地址用案名代替',
        '- todos：明日待辦，due 用 YYYY-MM-DD，沒有留空',
        '- missed：可能漏回的訊息（有人問了沒人回）'
    ].join('\n');
}

function logUserPrompt({ caseName, date, lines }) {
    return '案名：' + (caseName || '未對應') + '\n日期：' + date + '\n\n' + (lines.length ? lines.join('\n') : '（今天沒有訊息）');
}

// line_messages 文件 → 給 AI 的一行
function messageLine(m) {
    if (m.type === 'image') return m.time + ' ' + m.senderName + '：[照片] ' + (m.photoPath || '').split('/').pop();
    if (m.type === 'text') return m.time + ' ' + m.senderName + '：' + (m.mentionsOwner ? '[有 @家信] ' : '') + m.text;
    return m.time + ' ' + m.senderName + '：[' + m.type + ']';
}

function normalizeLog(parsed) {
    const p = parsed || {};
    const arr = (x) => Array.isArray(x) ? x.map(s => String(s).trim()).filter(Boolean).slice(0, 50) : [];
    const out = { weather: String(p.weather || '').trim(), ownerReport: String(p.ownerReport || '').trim(), missed: arr(p.missed) };
    LOG_KEYS.forEach(k => { out[k] = arr(p[k]); });
    out.todos = (Array.isArray(p.todos) ? p.todos : []).map(t => ({
        title: String((t && t.title) || '').trim(),
        owner: String((t && t.owner) || '').trim(),
        due: YMD.test(String((t && t.due) || '')) ? t.due : '',
        dueText: ''
    })).filter(t => t.title);
    return out;
}

// ---------- 每日重點（早上推給家信本人） ----------
function digestText(tasks, today, caseNameOf) {
    const open = (tasks || []).filter(t => !t.done && t.due);
    const overdue = open.filter(t => t.due < today).sort((a, b) => a.due.localeCompare(b.due));
    const dueToday = open.filter(t => t.due === today);
    const name = (t) => (caseNameOf ? caseNameOf(t.caseId) : t.caseId) || '未指定案件';
    const line = (t) => '・' + name(t) + '｜' + t.title + (t.owner ? '（' + t.owner + '）' : '');
    const out = ['早安，' + today.slice(5).replace('-', '/') + '（' + weekdayOf(today) + '）待辦重點'];
    out.push('', '今天到期 ' + dueToday.length + ' 件');
    dueToday.slice(0, 15).forEach(t => out.push(line(t)));
    out.push('', '逾期 ' + overdue.length + ' 件');
    overdue.slice(0, 15).forEach(t => out.push(line(t) + ' ' + t.due.slice(5).replace('-', '/')));
    if (dueToday.length + overdue.length > 30) out.push('', '（太多了，其餘請開管理入口看）');
    if (!dueToday.length && !overdue.length) out.push('', '今天沒有到期或逾期的待辦。');
    // LINE 單則文字上限 5000 字
    return out.join('\n').slice(0, 4900);
}

// ---------- 群組重點提醒（每天傍晚推給家信本人） ----------
const itemArr = (props) => ({
    type: 'array',
    items: { type: 'object', additionalProperties: false, required: Object.keys(props), properties: props }
});
const S = { type: 'string' };
const GROUP_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['needsReply', 'deadlines', 'decisions', 'watch'],
    properties: {
        needsReply: itemArr({ time: S, who: S, what: S }),   // 有人問家信、等家信決定，還沒人回
        deadlines: itemArr({ what: S, when: S, who: S }),    // 訊息裡提到的日期、期限、進場時間
        decisions: { type: 'array', items: S },              // 今天定案的事（顏色、尺寸、價錢、改圖）
        watch: { type: 'array', items: S }                   // 要注意：抱怨、延誤、追加費用、安全問題
    }
};

function groupSystemPrompt(ownerName) {
    const me = ownerName || '家信';
    return [
        '你是川互設計負責人「' + me + '」的助理，幫他看工作 LINE 群組今天的訊息，挑出他需要知道的事。',
        '繁體中文、台灣工地用語，每點一句話，簡短。只寫訊息裡看得到的事，不要猜；沒有就回空陣列。',
        '- needsReply：有人問' + me + '、@' + me + '、等' + me + '回覆或決定，到最後都沒有人回的。time 用訊息時間，who 是誰問的，what 是問什麼。已經有人回了就不要列。',
        '- deadlines：訊息裡提到的期限、進場、交貨、驗收、付款日期。when 照原文（例「12/26 上午」「下週一」），who 是負責的人或廠商，看不出來留空。',
        '- decisions：今天在群組裡講定的事（材質、顏色、尺寸、價錢、改圖、工期）。',
        '- watch：要特別注意的（業主不滿、延誤、追加費用、材料問題、安全問題）。',
        '- 不要列打招呼、貼圖、單純回覆「好」「收到」。業主電話地址不要寫出來。'
    ].join('\n');
}

function groupUserPrompt({ groupName, caseName, date, lines }) {
    return '群組：' + (groupName || '未知') + (caseName ? '（案件：' + caseName + '）' : '') + '\n日期：' + date + '\n\n' + lines.join('\n');
}

function normalizeGroupDigest(parsed) {
    const p = parsed || {};
    const objs = (x, keys) => (Array.isArray(x) ? x : []).map(o => {
        const r = {}; keys.forEach(k => { r[k] = String((o && o[k]) || '').trim().slice(0, 200); }); return r;
    }).filter(o => o[keys[keys.length - 1]] || o[keys[0]]).slice(0, 20);
    const strs = (x) => (Array.isArray(x) ? x : []).map(v => String(v).trim().slice(0, 200)).filter(Boolean).slice(0, 20);
    return {
        needsReply: objs(p.needsReply, ['time', 'who', 'what']).filter(o => o.what),
        deadlines: objs(p.deadlines, ['what', 'when', 'who']).filter(o => o.what),
        decisions: strs(p.decisions),
        watch: strs(p.watch)
    };
}

const isEmptyDigest = (d) => !d.needsReply.length && !d.deadlines.length && !d.decisions.length && !d.watch.length;

// results: [{ groupName, digest, messageCount, error? }]
function groupDigestText(results, date) {
    const out = [date.slice(5).replace('-', '/') + '（' + weekdayOf(date) + '）群組重點'];
    const quiet = [];
    results.forEach(r => {
        if (r.error) { out.push('', '【' + r.groupName + '】整理失敗，請自己看一下'); return; }
        const d = r.digest;
        if (isEmptyDigest(d)) { quiet.push(r.groupName); return; }
        out.push('', '【' + r.groupName + '】');
        d.needsReply.forEach(x => out.push('❗等你回：' + (x.time ? x.time + ' ' : '') + (x.who ? x.who + '：' : '') + x.what));
        d.deadlines.forEach(x => out.push('📅 ' + (x.when ? x.when + ' ' : '') + x.what + (x.who ? '（' + x.who + '）' : '')));
        d.decisions.forEach(x => out.push('✔ 定案：' + x));
        d.watch.forEach(x => out.push('⚠ ' + x));
    });
    if (quiet.length) out.push('', '沒有要你處理的：' + quiet.join('、'));
    if (!results.length) out.push('', '今天群組沒有訊息。');
    out.push('', '（AI 整理，可能漏看，重要的事請回群組確認）');
    return out.join('\n').slice(0, 4900);
}

module.exports = {
    TZ, taipeiParts, addDays, weekdayOf,
    verifySignature, DEFAULT_KEYWORDS, isTaskTrigger, mentionsUser, stripSelfMention,
    safeName, photoPath,
    TASK_SCHEMA, taskSystemPrompt, taskUserPrompt, normalizeTasks, taskSource,
    LOG_KEYS, LOG_SCHEMA, logSystemPrompt, logUserPrompt, messageLine, normalizeLog,
    digestText,
    GROUP_SCHEMA, groupSystemPrompt, groupUserPrompt, normalizeGroupDigest, isEmptyDigest, groupDigestText
};
