// 執行：node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const C = require('../assets/defect-core.js');

function sample() {
    const c = C.newCase('c1', '示範宅');
    c.plans.push({ id: 'p1', name: '平面', w: 1000, h: 500 });
    const add = (o) => Object.assign(C.addDefect(c, 'd' + c.nextNo, 'p1', 0.5, 0.5, 1000), o);
    add({ space: '主臥', trade: '油漆', note: '牆面補土痕', who: '阿明', due: '2027-01-08' });
    add({ space: '玄關', trade: '木作', note: '門片刮傷' });
    add({ space: '主臥', trade: '木作', note: '內部討論', forOwner: false });
    return c;
}
test('編號連續；刪掉有內容的不重用，空白誤點的收回', () => {
    const c = sample();
    C.removeDefect(c, 'd3');
    assert.equal(C.addDefect(c, 'x', 'p1', 2, -1, 1).no, 4);
    assert.deepEqual([c.defects.at(-1).x, c.defects.at(-1).y], [1, 0]);
    C.removeDefect(c, 'x');
    assert.equal(c.nextNo, 4);
});
test('業主清單：不含沒勾選的，依空間排；已通過的可隱藏', () => {
    const c = sample();
    C.setStatus(c.defects[1], 'ok', 2000);
    const all = C.report(c, { kind: 'owner', withDone: true });
    assert.deepEqual(all.groups.map(g => [g.name, g.items.map(d => d.no)]), [['玄關', [2]], ['主臥', [1]]]);
    assert.deepEqual(all.stats, { total: 2, open: 1, fixed: 0, ok: 1 });
    assert.equal(C.report(c, { kind: 'owner', withDone: false }).shown, 1);
});
test('工班清單與 LINE 文字：依工項，只列待改善', () => {
    const c = sample();
    C.setStatus(c.defects[1], 'fixed', 2000);
    assert.deepEqual(C.report(c, { kind: 'trade', trade: '木作' }).groups[0].items.map(d => d.no), [2, 3]);
    const t = C.workerText(c, '');
    assert.match(t, /待改善 2 項/);
    assert.match(t, /1\. 主臥：牆面補土痕｜阿明｜01\/08 前/);
    assert.doesNotMatch(t, /門片刮傷/);
});
test('空間：沒按看過就是未查驗，有沒通過的就是有缺失', () => {
    const c = sample(), state = (n) => C.spaceRows(c).find(r => r.name === n).state;
    assert.equal(state('玄關'), 'bad');
    C.setStatus(c.defects[1], 'ok', 1);
    assert.equal(state('玄關'), 'none');
    c.spaces[0].checkedAt = 5;
    assert.equal(state('玄關'), 'done');
});
test('狀態紀錄：同狀態不重複記', () => {
    const d = sample().defects[0];
    C.setStatus(d, 'open', 1); C.setStatus(d, 'fixed', 2); C.setStatus(d, 'fixed', 3);
    assert.deepEqual(d.log, [{ at: 2, status: 'fixed' }]);
    assert.equal(C.statusAt(d), 2);
});
test('讀回備份：正常的不變，壞掉的欄位補齊，不是備份就報錯', () => {
    const c = sample();
    assert.deepEqual(C.normalize(JSON.parse(JSON.stringify(c))), c);
    const n = C.normalize({ id: 'a', name: 'b', plans: [{ id: 'p', w: 1, h: 1 }], defects: [{ id: 'd', no: 7, planId: 'p', status: '??', x: 9 }, { id: 'e', planId: '沒這張' }, null] });
    assert.equal(n.defects.length, 1);
    assert.deepEqual([n.defects[0].status, n.defects[0].x, n.nextNo], ['open', 1, 8]);
    assert.throws(() => C.normalize([]));
});
test('縮放：游標底下那一點不動，也不超過上下限', () => {
    const v = C.fit(1000, 500, 400, 400);
    assert.deepEqual(v, { s: 0.4, x: 0, y: 100 });
    const z = C.zoomAt(v, 2, 100, 150, 0.1, 5);
    assert.ok(Math.abs((100 - z.x) / z.s - (100 - v.x) / v.s) < 1e-9);
    assert.equal(C.zoomAt(v, 100, 0, 0, 0.1, 5).s, 5);
});
