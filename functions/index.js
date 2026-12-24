// 川互小幫手｜LINE 交辦助理 第一版（初版程式，尚未部署、尚未實測）
// 規格：專案檔 handoffs/2b-LINE交辦助理規格書.md
//
// 1. lineWebhook   ：LINE 群組訊息 → 交辦變待辦（portal_tasks）、照片存 Storage、原文存 line_messages
// 2. dailyLogDraft ：每天 18:00 把各群組當天訊息整理成日誌草稿（line_log_drafts），家信在 line.html 看過才轉正式日誌
// 3. morningDigest ：每天 08:00 推一則今天到期／逾期待辦給家信本人（不推到群組）
// 4. groupDigest   ：每天 18:30 看各群組當天訊息，挑出「等你回、期限、定案、要注意」推給家信本人
// 到期追問（在群組提醒負責人）第二版才做。
'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret, defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');

const core = require('./lib/core');
const { makeLine } = require('./lib/line');
const { makeClaude } = require('./lib/claude');

admin.initializeApp();
const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

// 金鑰放 Firebase 祕密設定（firebase functions:secrets:set），不寫進程式碼
const LINE_CHANNEL_SECRET = defineSecret('LINE_CHANNEL_SECRET');
const LINE_CHANNEL_ACCESS_TOKEN = defineSecret('LINE_CHANNEL_ACCESS_TOKEN');
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
// 一般設定（部署時會問，或寫在 functions/.env）
const OWNER_LINE_USER_ID = defineString('OWNER_LINE_USER_ID', { default: '' });
const CLAUDE_MODEL = defineString('CLAUDE_MODEL', { default: 'claude-opus-5-5' });
const TASK_KEYWORDS = defineString('TASK_KEYWORDS', { default: '交辦,待辦' });
const REPLY_IN_GROUP = defineString('REPLY_IN_GROUP', { default: 'false' });
// true＝群組裡有人 @你 就馬上推一則提醒（每則都算進 LINE 每月 200 則免費額度）
const ALERT_ON_MENTION = defineString('ALERT_ON_MENTION', { default: 'false' });
const OWNER_NAME = defineString('OWNER_NAME', { default: '家信' });

const REGION = 'asia-east1'; // 台灣彰化機房

// ---------- 共用：案件名稱、群組資料 ----------
async function loadProjects() {
    const doc = await db.collection('appData').doc('engineering_tracker').get();
    return (doc.exists && doc.data().projects) || [];
}
function caseNameFrom(projects) {
    return (id) => {
        if (!id) return '';
        const p = projects.find(x => x.id === id);
        return p ? p.name : '';
    };
}

// 第一次看到的群組先記下來，caseId 空白，等家信在 line.html 選對應案件
async function ensureGroup(line, groupId) {
    const ref = db.collection('line_groups').doc(groupId);
    const snap = await ref.get();
    if (snap.exists) return { id: groupId, ...snap.data() };
    const name = await line.groupName(groupId);
    const data = { name: name || '（未命名群組）', caseId: '', active: true, createdAt: FieldValue.serverTimestamp() };
    await ref.set(data);
    return { id: groupId, ...data };
}

// ---------- 1. webhook ----------
exports.lineWebhook = onRequest(
    { region: REGION, secrets: [LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN, ANTHROPIC_API_KEY], timeoutSeconds: 120, memory: '512MiB' },
    async (req, res) => {
        if (req.method !== 'POST') { res.status(405).send('Method Not Allowed'); return; }
        if (!core.verifySignature(req.rawBody, req.get('x-line-signature'), LINE_CHANNEL_SECRET.value())) {
            logger.warn('簽章不符，拒絕');
            res.status(401).send('Bad signature');
            return;
        }
        const events = (req.body && req.body.events) || [];
        const line = makeLine(LINE_CHANNEL_ACCESS_TOKEN.value());
        const ctx = { line, claude: null, projects: null };
        // 先處理完再回 200：Cloud Functions 回應後就不保證繼續跑
        await Promise.all(events.map(ev => handleEvent(ev, ctx).catch(e => logger.error('處理事件失敗', { type: ev.type, err: e.message }))));
        res.status(200).send('OK');
    }
);

async function handleEvent(ev, ctx) {
    const src = ev.source || {};

    // 一對一聊天：只回「你的 LINE ID」，讓家信拿去設定 OWNER_LINE_USER_ID。其他不處理。
    if (src.type === 'user') {
        if (ev.type === 'message' && ev.message.type === 'text' && /我的\s*ID/i.test(ev.message.text) && ev.replyToken) {
            await ctx.line.reply(ev.replyToken, '你的 LINE ID：' + src.userId + '\n（設定到 OWNER_LINE_USER_ID，每天早上的待辦重點才會推給你）');
        }
        return;
    }
    if (src.type !== 'group') return; // 多人聊天室（room）先不處理（未確認需不需要）

    const groupId = src.groupId;
    if (ev.type === 'join') { await ensureGroup(ctx.line, groupId); return; }
    if (ev.type === 'leave') { await db.collection('line_groups').doc(groupId).set({ active: false }, { merge: true }); return; }
    if (ev.type !== 'message') return;

    const msg = ev.message;
    const group = await ensureGroup(ctx.line, groupId);
    const senderName = src.userId ? (await ctx.line.memberName(groupId, src.userId)) || '未知' : '未知';
    const t = core.taipeiParts(ev.timestamp);

    // 同一則訊息 LINE 重送時不重複處理：用訊息 ID 當文件 ID
    const msgRef = db.collection('line_messages').doc(msg.id);
    const base = {
        groupId, caseId: group.caseId || '', date: t.date, time: t.time,
        userId: src.userId || '', senderName, type: msg.type,
        createdAt: FieldValue.serverTimestamp()
    };

    if (msg.type === 'text') {
        const owner = OWNER_LINE_USER_ID.value();
        const mentionsOwner = core.mentionsUser(msg, owner);
        try {
            await msgRef.create({ ...base, text: msg.text, mentionsOwner });
        } catch (e) {
            if (e.code === 6) return; // ALREADY_EXISTS：重送，略過
            throw e;
        }
        if (mentionsOwner && ALERT_ON_MENTION.value() === 'true') {
            await ctx.line.push(owner, '【' + group.name + '】' + senderName + ' @你：\n' + msg.text.slice(0, 500))
                .catch(e => logger.error('提醒推播失敗', { err: e.message }));
        }
        const keywords = TASK_KEYWORDS.value().split(',').map(s => s.trim()).filter(Boolean);
        if (core.isTaskTrigger(msg, keywords)) await handleTask(ev, ctx, { group, senderName, msgRef });
        return;
    }

    if (msg.type === 'image') {
        const path = core.photoPath({ caseId: group.caseId, groupId, ms: ev.timestamp, senderName, messageId: msg.id, ext: 'jpg' });
        try {
            await msgRef.create({ ...base, photoPath: path, photoStatus: 'saving' });
        } catch (e) {
            if (e.code === 6) return;
            throw e;
        }
        try {
            // 外部連結的圖片（contentProvider.type = external）不在 LINE 主機上，先只記網址
            if (msg.contentProvider && msg.contentProvider.type === 'external') {
                await msgRef.update({ photoStatus: 'external', photoUrl: msg.contentProvider.originalContentUrl || '' });
                return;
            }
            const { buffer, contentType } = await ctx.line.content(msg.id);
            await admin.storage().bucket().file(path).save(buffer, { contentType, resumable: false, metadata: { metadata: { groupId, sender: senderName, lineMessageId: msg.id } } });
            await msgRef.update({ photoStatus: 'saved' });
        } catch (e) {
            await msgRef.update({ photoStatus: 'failed', photoError: e.message });
            throw e;
        }
        return;
    }

    // 貼圖、影片、檔案、位置：先只記類型，給收工整理參考（影片／檔案歸檔第二版再看）
    try { await msgRef.create(base); } catch (e) { if (e.code !== 6) throw e; }
}

async function handleTask(ev, ctx, { group, senderName, msgRef }) {
    if (!ctx.claude) ctx.claude = makeClaude(ANTHROPIC_API_KEY.value(), CLAUDE_MODEL.value());
    if (!ctx.projects) ctx.projects = await loadProjects();
    const caseName = caseNameFrom(ctx.projects)(group.caseId);
    const text = core.stripSelfMention(ev.message);
    const t = core.taipeiParts(ev.timestamp);

    let tasks;
    try {
        const parsed = await ctx.claude.json({
            system: core.taskSystemPrompt(),
            user: core.taskUserPrompt({ text, senderName, groupName: group.name, caseName, date: t.date }),
            schema: core.TASK_SCHEMA,
            effort: 'low',
            maxTokens: 2000
        });
        tasks = core.normalizeTasks(parsed);
    } catch (e) {
        await msgRef.update({ taskStatus: 'failed', taskError: e.message });
        throw e;
    }

    const source = core.taskSource({ groupName: group.name, ms: ev.timestamp, senderName });
    const batch = db.batch();
    tasks.forEach(task => batch.set(db.collection('portal_tasks').doc(), {
        title: task.title, caseId: group.caseId || '', owner: task.owner, due: task.due,
        source: source + (task.uncertain ? '｜未確認：' + task.uncertain : ''),
        done: false, createdAt: FieldValue.serverTimestamp(), createdBy: 'LINE 小幫手',
        // 規格：AI 產出都是草稿，家信在 line.html 按「確認」才算
        aiDraft: true, lineMessageId: ev.message.id, lineGroupId: group.id, lineText: text
    }));
    batch.update(msgRef, { taskStatus: 'done', taskCount: tasks.length });
    await batch.commit();

    if (REPLY_IN_GROUP.value() === 'true' && ev.replyToken && tasks.length) {
        const lines = tasks.map(x => '・' + x.title + (x.owner ? '（' + x.owner + '）' : '') + (x.due ? ' ' + x.due.slice(5).replace('-', '/') : ''));
        await ctx.line.reply(ev.replyToken, '已記下待辦：\n' + lines.join('\n'));
    }
}

// ---------- 2. 收工整理：日誌草稿 ----------
exports.dailyLogDraft = onSchedule(
    { region: REGION, schedule: '0 18 * * *', timeZone: core.TZ, secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 540, memory: '512MiB' },
    async () => { await buildLogDrafts(core.taipeiParts(Date.now()).date); }
);

async function buildLogDrafts(date) {
    const snap = await db.collection('line_messages').where('date', '==', date).get();
    if (snap.empty) { logger.info('今天沒有 LINE 訊息', { date }); return; }

    const groups = {};
    (await db.collection('line_groups').get()).docs.forEach(d => { groups[d.id] = { id: d.id, ...d.data() }; });
    const projects = await loadProjects();
    const caseName = caseNameFrom(projects);
    const claude = makeClaude(ANTHROPIC_API_KEY.value(), CLAUDE_MODEL.value());

    // 依「目前」群組對應的案件分組；沒對應案件的群組各自一份
    const buckets = {};
    snap.docs.map(d => d.data()).forEach(m => {
        const g = groups[m.groupId] || {};
        const key = g.caseId || ('group_' + m.groupId);
        (buckets[key] = buckets[key] || { caseId: g.caseId || '', groupIds: new Set(), groupNames: new Set(), msgs: [] });
        buckets[key].groupIds.add(m.groupId);
        buckets[key].groupNames.add(g.name || m.groupId);
        buckets[key].msgs.push(m);
    });

    for (const [key, b] of Object.entries(buckets)) {
        const ref = db.collection('line_log_drafts').doc(key + '_' + date);
        const old = await ref.get();
        if (old.exists && old.data().status === 'accepted') continue; // 已轉正式日誌就不蓋掉
        b.msgs.sort((x, y) => x.time.localeCompare(y.time));
        const lines = b.msgs.map(core.messageLine);
        const name = caseName(b.caseId) || [...b.groupNames].join('、');
        try {
            const parsed = await claude.json({
                system: core.logSystemPrompt(),
                user: core.logUserPrompt({ caseName: name, date, lines }),
                schema: core.LOG_SCHEMA,
                effort: 'medium',
                maxTokens: 8000
            });
            await ref.set({
                caseId: b.caseId, date, groupIds: [...b.groupIds], groupNames: [...b.groupNames],
                messageCount: b.msgs.length, raw: lines.join('\n'),
                draft: core.normalizeLog(parsed), status: 'draft',
                createdAt: FieldValue.serverTimestamp(), createdBy: 'LINE 小幫手'
            });
        } catch (e) {
            logger.error('日誌草稿失敗', { key, err: e.message });
            await ref.set({ caseId: b.caseId, date, groupIds: [...b.groupIds], raw: lines.join('\n'), status: 'failed', error: e.message, createdAt: FieldValue.serverTimestamp() }, { merge: true });
        }
    }
}

// ---------- 3. 每日重點：推給家信本人 ----------
exports.morningDigest = onSchedule(
    { region: REGION, schedule: '0 8 * * *', timeZone: core.TZ, secrets: [LINE_CHANNEL_ACCESS_TOKEN] },
    async () => {
        const to = OWNER_LINE_USER_ID.value();
        if (!to) { logger.warn('還沒設定 OWNER_LINE_USER_ID，不推播'); return; }
        const today = core.taipeiParts(Date.now()).date;
        const snap = await db.collection('portal_tasks').where('done', '==', false).get();
        const tasks = snap.docs.map(d => d.data());
        const text = core.digestText(tasks, today, caseNameFrom(await loadProjects()));
        await makeLine(LINE_CHANNEL_ACCESS_TOKEN.value()).push(to, text);
        await db.collection('line_digests').doc(today).set({ text, sentAt: FieldValue.serverTimestamp() });
    }
);

// ---------- 4. 群組重點提醒 ----------
exports.groupDigest = onSchedule(
    { region: REGION, schedule: '30 18 * * *', timeZone: core.TZ, secrets: [ANTHROPIC_API_KEY, LINE_CHANNEL_ACCESS_TOKEN], timeoutSeconds: 540, memory: '512MiB' },
    async () => {
        const to = OWNER_LINE_USER_ID.value();
        const date = core.taipeiParts(Date.now()).date;
        const snap = await db.collection('line_messages').where('date', '==', date).get();

        const groups = {};
        (await db.collection('line_groups').get()).docs.forEach(d => { groups[d.id] = { id: d.id, ...d.data() }; });
        const caseName = caseNameFrom(await loadProjects());
        const byGroup = {};
        snap.docs.map(d => d.data()).forEach(m => { (byGroup[m.groupId] = byGroup[m.groupId] || []).push(m); });

        const claude = makeClaude(ANTHROPIC_API_KEY.value(), CLAUDE_MODEL.value());
        const results = [];
        for (const [groupId, msgs] of Object.entries(byGroup)) {
            const g = groups[groupId] || { name: groupId };
            if (g.digest === false) continue; // 在 line.html 關掉提醒的群組
            // 只有貼圖、照片的群組不用花 Claude 費用
            if (!msgs.some(m => m.type === 'text')) continue;
            msgs.sort((a, b) => a.time.localeCompare(b.time));
            try {
                const parsed = await claude.json({
                    system: core.groupSystemPrompt(OWNER_NAME.value()),
                    user: core.groupUserPrompt({ groupName: g.name, caseName: caseName(g.caseId), date, lines: msgs.map(core.messageLine) }),
                    schema: core.GROUP_SCHEMA,
                    effort: 'medium',
                    maxTokens: 4000
                });
                results.push({ groupId, groupName: g.name, messageCount: msgs.length, digest: core.normalizeGroupDigest(parsed) });
            } catch (e) {
                logger.error('群組重點失敗', { groupId, err: e.message });
                results.push({ groupId, groupName: g.name, messageCount: msgs.length, error: e.message });
            }
        }

        const text = core.groupDigestText(results, date);
        await db.collection('line_group_digests').doc(date).set({ date, text, results, createdAt: FieldValue.serverTimestamp() });
        if (!results.length) return; // 今天都沒訊息就不推，省則數
        if (!to) { logger.warn('還沒設定 OWNER_LINE_USER_ID，只存不推'); return; }
        await makeLine(LINE_CHANNEL_ACCESS_TOKEN.value()).push(to, text);
    }
);
