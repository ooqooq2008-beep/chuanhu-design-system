// 川互設計 - 平面圖記缺失：純邏輯（不碰畫面、不連網路）
// 瀏覽器用 window.DefectCore；測試用 require（node --test tests/*.test.js）
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DefectCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const STATUS = [
        { key: 'open', label: '待改善' },
        { key: 'fixed', label: '待複驗' },
        { key: 'ok', label: '已通過' }
    ];
    const SPACES = ['玄關', '客廳', '餐廳', '廚房', '主臥', '次臥', '書房', '主浴', '客浴', '陽台'];
    const TRADES = ['保護', '拆除', '水電', '空調', '泥作', '木作', '系統櫃', '油漆', '鐵件', '石材', '玻璃', '木地板', '清潔', '其他'];
    const NO_SPACE = '未填空間', NO_TRADE = '未填工項';

    const statusLabel = (k) => (STATUS.find(s => s.key === k) || STATUS[0]).label;
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const str = (v) => typeof v === 'string' ? v : '';
    const num = (v, d) => typeof v === 'number' && isFinite(v) ? v : d;
    const list = (v) => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];

    const newCase = (id, name) => ({ id, name, nextNo: 1, plans: [], spaces: SPACES.map(n => ({ name: n, checkedAt: 0 })), defects: [] });

    // 編號整案連續，刪掉的號碼不再用，免得業主和工班手上的舊清單對不起來
    function addDefect(c, id, planId, x, y, now) {
        const d = { id, no: c.nextNo++, planId, x: clamp(x, 0, 1), y: clamp(y, 0, 1), space: '', trade: '', note: '', who: '', due: '',
            forOwner: true, status: 'open', createdAt: now, log: [], photos: [] };
        c.defects.push(d);
        return d;
    }
    const isBlank = (d) => !d.space && !d.trade && !d.note.trim() && !d.who.trim() && !d.due && !d.photos.length && d.status === 'open';
    function removeDefect(c, id) {
        const d = c.defects.find(x => x.id === id);
        c.defects = c.defects.filter(x => x.id !== id);
        // 誤點又沒填東西的最後一筆，號碼收回
        if (d && isBlank(d) && d.no === c.nextNo - 1) c.nextNo--;
    }
    function setStatus(d, status, now) {
        if (d.status === status) return;
        d.status = status;
        d.log.push({ at: now, status });
    }
    const statusAt = (d) => d.log.length ? d.log[d.log.length - 1].at : d.createdAt;

    function stats(defects) {
        const n = { total: defects.length, open: 0, fixed: 0, ok: 0 };
        defects.forEach(d => { n[d.status]++; });
        return n;
    }
    // 還有沒通過的缺失 → 有缺失；沒有缺失但沒按過「看過了」→ 未查驗，不會自己變成已查驗
    function spaceRows(c, defects) {
        return c.spaces.map(s => {
            const n = stats((defects || c.defects).filter(d => d.space === s.name));
            return { name: s.name, checkedAt: s.checkedAt, ...n, state: n.open + n.fixed ? 'bad' : s.checkedAt ? 'done' : 'none' };
        });
    }
    const filterDefects = (defects, f) => defects.filter(d =>
        (!f.status || (f.status === 'undone' ? d.status !== 'ok' : d.status === f.status)) &&
        (!f.space || (d.space || NO_SPACE) === f.space) && (!f.trade || (d.trade || NO_TRADE) === f.trade));

    // 依空間或工項分組；順序照清單，沒填的排最後
    function groupBy(defects, field, order) {
        const none = field === 'space' ? NO_SPACE : NO_TRADE, map = new Map();
        defects.slice().sort((a, b) => a.no - b.no).forEach(d => {
            const k = d[field] || none;
            if (!map.has(k)) map.set(k, []);
            map.get(k).push(d);
        });
        const rank = (k) => { const i = order.indexOf(k); return k === none ? 1e6 : i < 0 ? 1e5 : i; };
        return [...map].map(([name, items]) => ({ name, items })).sort((a, b) => rank(a.name) - rank(b.name));
    }

    // kind：owner＝給業主（依空間，只放勾選給業主看的，不含負責人）；trade＝給工班（依工項）
    function report(c, opt) {
        const owner = opt.kind === 'owner';
        const base = owner ? c.defects.filter(d => d.forOwner) : filterDefects(c.defects, { trade: opt.trade });
        const shown = opt.withDone ? base : base.filter(d => d.status !== 'ok');
        const rows = spaceRows(c, base);
        return {
            kind: opt.kind, title: owner ? '驗收缺失清單' : '缺失改善通知' + (opt.trade ? '（' + opt.trade + '）' : ''),
            stats: stats(base), shown: shown.length,
            groups: groupBy(shown, owner ? 'space' : 'trade', owner ? c.spaces.map(s => s.name) : TRADES),
            plans: c.plans.map(p => ({ ...p, pins: shown.filter(d => d.planId === p.id) })).filter(p => p.pins.length),
            unchecked: owner ? rows.filter(r => !r.checkedAt).map(r => r.name) : [], spaces: rows.length
        };
    }
    function workerText(c, trade) {
        const rows = filterDefects(c.defects, { status: 'open', trade });
        if (!rows.length) return '';
        const out = ['【' + c.name + '｜待改善 ' + rows.length + ' 項】'];
        groupBy(rows, 'trade', TRADES).forEach(g => {
            out.push('', '■ ' + g.name);
            g.items.forEach(d => out.push(d.no + '. ' + (d.space || NO_SPACE) + '：' + (d.note.trim().replace(/\s*\n\s*/g, '；') || '（看照片）') +
                (d.who.trim() ? '｜' + d.who.trim() : '') + (d.due ? '｜' + d.due.slice(5).replace('-', '/') + ' 前' : '')));
        });
        return out.join('\n');
    }

    // 讀回存檔或備份：補齊缺的欄位、丟掉不合規則的，免得壞檔讓整頁打不開
    function normalize(raw) {
        if (!raw || typeof raw !== 'object' || !str(raw.id) || !str(raw.name)) throw new Error('看不懂這個檔案的內容');
        const c = { id: raw.id, name: raw.name, nextNo: 1, plans: [], spaces: [], defects: [] };
        c.plans = list(raw.plans).filter(p => str(p.id) && num(p.w, 0) > 0 && num(p.h, 0) > 0).map(p => ({ id: p.id, name: str(p.name) || '平面圖', w: p.w, h: p.h }));
        list(raw.spaces).forEach(s => { if (str(s.name) && !c.spaces.some(x => x.name === s.name)) c.spaces.push({ name: s.name, checkedAt: num(s.checkedAt, 0) }); });
        const st = (k) => STATUS.some(s => s.key === k);
        c.defects = list(raw.defects).filter(d => str(d.id) && c.plans.some(p => p.id === d.planId)).map(d => ({
            id: d.id, no: num(d.no, 0), planId: d.planId, x: clamp(num(d.x, 0.5), 0, 1), y: clamp(num(d.y, 0.5), 0, 1),
            space: str(d.space), trade: str(d.trade), note: str(d.note), who: str(d.who), due: /^\d{4}-\d{2}-\d{2}$/.test(str(d.due)) ? d.due : '',
            forOwner: d.forOwner !== false, status: st(d.status) ? d.status : 'open', createdAt: num(d.createdAt, 0),
            log: list(d.log).filter(x => st(x.status)).map(x => ({ at: num(x.at, 0), status: x.status })),
            photos: list(d.photos).filter(p => str(p.id)).map(p => ({ id: p.id, kind: p.kind === 'after' ? 'after' : 'before', at: num(p.at, 0) }))
        }));
        c.nextNo = Math.max(num(raw.nextNo, 1), ...c.defects.map(d => d.no + 1), 1);
        return c;
    }
    const blobIds = (c) => c.plans.map(p => p.id).concat(...c.defects.map(d => d.photos.map(p => p.id)));

    // ---------------- 圖面縮放 ----------------
    const fit = (w, h, W, H) => { const s = Math.min(W / w, H / h); return { s, x: (W - w * s) / 2, y: (H - h * s) / 2 }; };
    // 以畫面上 (px, py) 為中心縮放，那一點底下的圖面位置不動
    function zoomAt(v, k, px, py, min, max) {
        const s = clamp(v.s * k, min, max), r = s / v.s;
        return { s, x: px - (px - v.x) * r, y: py - (py - v.y) * r };
    }

    return { STATUS, SPACES, TRADES, NO_SPACE, NO_TRADE, statusLabel, newCase, addDefect, isBlank, removeDefect, setStatus, statusAt, stats, spaceRows,
        filterDefects, groupBy, report, workerText, normalize, blobIds, fit, zoomAt };
});
