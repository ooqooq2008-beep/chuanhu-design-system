// 執行：cd functions && node --test test/*.test.js   （只測純邏輯，不需要安裝套件、不連網路）
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const core = require('../lib/core');

test('台灣時間：UTC 16:30 已經是隔天 00:30', () => {
    const ms = Date.UTC(2026, 11, 18, 16, 30, 5);
    const t = core.taipeiParts(ms);
    assert.equal(t.date, '2026-12-19');
    assert.equal(t.time, '00:30');
    assert.equal(t.md, '12/19');
    assert.equal(t.hhmmss, '003005');
});

test('addDays 跨月跨年', () => {
    assert.equal(core.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(core.weekdayOf('2026-12-18'), '五');
});

test('LINE 簽章：對的過、錯的擋', () => {
    const body = Buffer.from('{"events":[]}');
    const sig = crypto.createHmac('sha256', 'secret').update(body).digest('base64');
    assert.equal(core.verifySignature(body, sig, 'secret'), true);
    assert.equal(core.verifySignature(body, sig, 'other'), false);
    assert.equal(core.verifySignature(body, '', 'secret'), false);
    assert.equal(core.verifySignature(body, 'short', 'secret'), false);
});

test('只有 @小幫手 或關鍵字才當交辦', () => {
    const at = { type: 'text', text: '@川互小幫手 阿明明天打壓', mention: { mentionees: [{ index: 0, length: 6, isSelf: true, type: 'user' }] } };
    const atOther = { type: 'text', text: '@阿明 明天打壓', mention: { mentionees: [{ index: 0, length: 3, isSelf: false, type: 'user' }] } };
    assert.equal(core.isTaskTrigger(at), true);
    assert.equal(core.isTaskTrigger(atOther), false);
    assert.equal(core.isTaskTrigger({ type: 'text', text: '交辦：明天回覆吊燈位置' }), true);
    assert.equal(core.isTaskTrigger({ type: 'text', text: '今天下雨' }), false);
    assert.equal(core.isTaskTrigger({ type: 'image' }), false);
    assert.equal(core.isTaskTrigger({ type: 'text', text: '今天下雨' }, ['下雨']), true);
});

test('拿掉 @小幫手，保留其他 @', () => {
    const msg = { type: 'text', text: '@川互小幫手 @阿明 明天打壓', mention: { mentionees: [
        { index: 0, length: 6, isSelf: true }, { index: 7, length: 3, isSelf: false }] } };
    assert.equal(core.stripSelfMention(msg), '@阿明 明天打壓');
});

test('照片路徑：案件／日期／時間_傳送人', () => {
    const ms = Date.UTC(2026, 11, 18, 9, 10, 0); // 台灣 17:10
    assert.equal(core.photoPath({ caseId: 'p123', groupId: 'Cxx', ms, senderName: '阿明 水電', messageId: '1234567890', ext: 'jpg' }),
        'line-photos/p123/2026-12-18/171000_阿明_水電_567890.jpg');
    assert.match(core.photoPath({ caseId: '', groupId: 'Cabc', ms, senderName: '', messageId: '1' }), /^line-photos\/未對應案件_Cabc\//);
    assert.equal(core.safeName('a/b:c'), 'a_b_c');
});

test('AI 回來的待辦會再檢查', () => {
    const out = core.normalizeTasks({ tasks: [
        { title: ' 打壓測試 ', owner: '阿明', due: '2026-12-19', uncertain: '' },
        { title: '', owner: 'x', due: '', uncertain: '' },
        { title: '回覆吊燈', owner: '', due: '明天', uncertain: '' }
    ] });
    assert.equal(out.length, 2);
    assert.deepEqual(out[0], { title: '打壓測試', owner: '阿明', due: '2026-12-19', uncertain: '' });
    assert.equal(out[1].due, '');
    assert.deepEqual(core.normalizeTasks(null), []);
    assert.deepEqual(core.normalizeTasks({ tasks: 'x' }), []);
});

test('待辦來源格式', () => {
    const ms = Date.UTC(2026, 11, 18, 9, 10, 0);
    assert.equal(core.taskSource({ groupName: '信義林宅', ms, senderName: '阿明' }), 'LINE 信義林宅 12/18 17:10 阿明');
});

test('日誌草稿正規化：欄位齊全、期限格式', () => {
    const out = core.normalizeLog({ crew: ['水電／2／阿明'], done: 'x', todos: [{ title: '封板', owner: '木工', due: '12/20' }] });
    core.LOG_KEYS.forEach(k => assert.ok(Array.isArray(out[k]), k));
    assert.deepEqual(out.crew, ['水電／2／阿明']);
    assert.deepEqual(out.done, []);
    assert.equal(out.todos[0].due, '');
});

test('訊息轉成一行', () => {
    assert.equal(core.messageLine({ type: 'text', time: '09:00', senderName: '阿明', text: '到了' }), '09:00 阿明：到了');
    assert.equal(core.messageLine({ type: 'image', time: '09:01', senderName: '阿明', photoPath: 'a/b/c.jpg' }), '09:01 阿明：[照片] c.jpg');
    assert.equal(core.messageLine({ type: 'sticker', time: '09:02', senderName: '阿明' }), '09:02 阿明：[sticker]');
});

test('每日重點：今天到期、逾期分開，已完成不算', () => {
    const tasks = [
        { title: 'A', caseId: 'c1', due: '2026-12-18', done: false, owner: '阿明' },
        { title: 'B', caseId: 'c1', due: '2026-12-10', done: false },
        { title: 'C', caseId: 'c2', due: '2026-12-10', done: true },
        { title: 'D', caseId: 'c2', due: '2026-12-25', done: false },
        { title: 'E', caseId: '', due: '', done: false }
    ];
    const txt = core.digestText(tasks, '2026-12-18', id => ({ c1: '信義林宅' })[id] || '');
    assert.match(txt, /今天到期 1 件\n・信義林宅｜A（阿明）/);
    assert.match(txt, /逾期 1 件\n・信義林宅｜B 12\/10/);
    assert.doesNotMatch(txt, /｜C|｜D|｜E/);
    assert.match(core.digestText([], '2026-12-18'), /今天沒有到期或逾期的待辦/);
});

test('結構化輸出 schema：每層都關掉額外欄位、列出必填', () => {
    const check = (s) => {
        if (s.type === 'object') {
            assert.equal(s.additionalProperties, false);
            assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
            Object.values(s.properties).forEach(check);
        }
        if (s.type === 'array') check(s.items);
    };
    check(core.TASK_SCHEMA);
    check(core.LOG_SCHEMA);
    check(core.GROUP_SCHEMA);
});

test('有沒有 @ 到家信', () => {
    const msg = { type: 'text', text: '@家信 吊燈要裝哪', mention: { mentionees: [{ index: 0, length: 3, userId: 'Uowner' }] } };
    assert.equal(core.mentionsUser(msg, 'Uowner'), true);
    assert.equal(core.mentionsUser(msg, 'Uother'), false);
    assert.equal(core.mentionsUser(msg, ''), false);
    assert.match(core.messageLine({ type: 'text', time: '10:00', senderName: '業主', text: '吊燈要裝哪', mentionsOwner: true }), /\[有 @家信\]/);
});

test('群組重點：整理、空的群組合併成一行', () => {
    const d = core.normalizeGroupDigest({
        needsReply: [{ time: '10:00', who: '業主', what: '主臥吊燈位置' }, { time: '', who: '', what: '' }],
        deadlines: [{ what: '系統櫃進場', when: '12/26 上午', who: '櫃廠' }],
        decisions: ['浴室磁磚改霧面'], watch: [' ']
    });
    assert.equal(d.needsReply.length, 1);
    assert.deepEqual(d.watch, []);
    const txt = core.groupDigestText([
        { groupName: '信義林宅', digest: d },
        { groupName: '大安陳宅', digest: core.normalizeGroupDigest({}) },
        { groupName: '內湖', error: 'x' }
    ], '2026-12-24');
    assert.match(txt, /^12\/24（四）群組重點/);
    assert.match(txt, /【信義林宅】\n❗等你回：10:00 業主：主臥吊燈位置\n📅 12\/26 上午 系統櫃進場（櫃廠）\n✔ 定案：浴室磁磚改霧面/);
    assert.match(txt, /【內湖】整理失敗/);
    assert.match(txt, /沒有要你處理的：大安陳宅/);
    assert.ok(core.isEmptyDigest(core.normalizeGroupDigest(null)));
});
