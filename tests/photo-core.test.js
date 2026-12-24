// 執行：node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const C = require('../assets/photo-core.js');

// 2×2 紅色 JPEG，EXIF：2026:12:24 10:05:11、25.0143N 121.4672E（假座標）
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/4QC6RXhpZgAATU0AKgAAAAgAAodpAAQAAAABAAAAJoglAAQAAAABAAAATAAAAAAAAZADAAIAAAAUAAAAOAAAAAAyMDI2OjEyOjI0IDEwOjA1OjExAAAEAAEAAgAAAAJOAAAAAAIABQAAAAMAAACCAAMAAgAAAAJFAAAAAAQABQAAAAMAAACaAAAAAAAAABkAAAABAAAAAAAAAAEAAAUHAAAAGQAAAHkAAAABAAAAHAAAAAEAAAAwAAAAGf/bAEMABAMDAwMCBAMDAwQEBAUGCgYGBQUGDAgJBwoODA8ODgwNDQ8RFhMPEBURDQ0TGhMVFxgZGRkPEhsdGxgdFhgZGP/bAEMBBAQEBgUGCwYGCxgQDRAYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGP/AABEIAAIAAgMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APneiiivzs/sg//Z', 'base64');
const toBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const photo = (o) => ({ name: 'a.jpg', caseId: 'A', date: '2026-12-24', time: '', place: '', trade: '', note: '', by: '', forOwner: true, timeFrom: '相機', ...o });

test('EXIF：讀出拍攝時間與 GPS', () => {
    const x = C.readExif(toBuffer(JPEG));
    assert.equal(x.date, '2026-12-24');
    assert.equal(x.time, '10:05');
    assert.ok(C.distance(x.gps, { lat: 25.0143, lng: 121.4672 }) < 5);
});
test('EXIF：沒有或壞掉都不會出錯', () => {
    const none = { date: '', time: '', gps: null };
    assert.deepEqual(C.readExif(new ArrayBuffer(0)), none);
    assert.deepEqual(C.readExif(new TextEncoder().encode('不是照片').buffer), none);
    assert.doesNotThrow(() => C.readExif(toBuffer(JPEG.subarray(0, 60))));
});
test('認案子：最近的一案；範圍外不猜；兩案都近要確認', () => {
    const cases = [{ id: 'A', gps: { lat: 25, lng: 121 } }, { id: 'B', gps: { lat: 25.001, lng: 121 } }, { id: 'C', gps: null }];
    assert.deepEqual(C.matchCase({ lat: 24.9995, lng: 121 }, cases, 150), { caseId: 'A', ambiguous: false });
    assert.deepEqual(C.matchCase({ lat: 25.0006, lng: 121 }, cases, 150), { caseId: 'B', ambiguous: true });
    assert.deepEqual(C.matchCase({ lat: 25.01, lng: 121 }, cases, 150), { caseId: '', ambiguous: false });
    assert.deepEqual(C.matchCase(null, cases, 150), { caseId: '', ambiguous: false });
});
test('分組：依案件和日期，組內照時間，沒時間的排最後', () => {
    const g = C.groupPhotos([photo({ name: '3' }), photo({ name: '2', time: '15:00' }), photo({ name: '1', time: '09:00' }), photo({ caseId: 'B' }), photo({ caseId: '' }), photo({ date: '' })]);
    assert.deepEqual(g.map(x => x.key), ['A|2026-12-24', 'B|2026-12-24']);
    assert.deepEqual(g[0].photos.map(p => p.name), ['1', '2', '3']);
});
test('檔名：去掉不能用的字元，沒時間會標明', () => {
    assert.equal(C.baseName(photo({ time: '09:03', place: '主臥/更衣', trade: '木作' }), 1), '20261224_0903_01_主臥_更衣_木作');
    assert.equal(C.baseName(photo({}), 2), '20261224_時間未確認_02');
    assert.equal(C.safeName('../a: b. '), '.._a_ b');
});
test('Claude 回覆拆回各欄', () => {
    const r = C.parseReply('**【照片】**\n照片 1｜浴室｜水電｜進水管\n- 照片 2｜未確認｜木作｜\n【今日完成】\n- （水電）進水管，浴室\n- （木作）角料，客廳\n【材料進場】\n無\n【業主回報稿】\n您好\n今天完成進水管');
    assert.deepEqual(r.photos[1], { place: '浴室', trade: '水電', note: '進水管' });
    assert.deepEqual(r.photos[2], { place: '', trade: '木作', note: '' });
    assert.equal(r.log.done, '（水電）進水管，浴室\n（木作）角料，客廳');
    assert.equal(r.log.materials, '');
    assert.equal(r.log.ownerReport, '您好\n今天完成進水管');
});
test('業主稿不含內部問題與待辦', () => {
    const t = C.ownerDraft({ done: '（水電）進水管，浴室', problems: '排水管位置不符', todos: '問設計' });
    assert.match(t, /進水管，浴室/);
    assert.doesNotMatch(t, /排水管|問設計|（水電）/);
});
test('CSV：公式開頭的內容不會被 Excel 執行', () => {
    assert.match(C.csv('A', { photos: [photo({ note: '=1+1' })] }), /"'=1\+1"/);
});
