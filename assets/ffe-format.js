// 川互設計 - 軟裝清單格式（ffe.html 與報價系統共用）
// 負責：檢查 AI 回傳的 JSON、組成報價單備註。AI 判讀的欄位沒核實前一律帶「未確認」。
window.FFE = (function () {
    'use strict';
    const CHECKS = [['size', '尺寸'], ['material', '材質'], ['brand', '品牌'], ['qty', '數量']];
    const text = (v) => String(v ?? '').replace(/[\s\u3000]+/g, ' ').trim();
    const num = (v, fallback) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : fallback; };
    // 只留有意義的值；AI 常直接把「未確認」寫進欄位，視為空白
    const value = (v) => { const s = text(v); return /^(未確認|不明|無|N\/?A|-|—)$/i.test(s) ? '' : s; };

    // categories：報價系統的工程類別；對不到就放「其他工程」
    function catIndexOf(v, categories) {
        const pure = (c) => c.split('. ').pop().replace(/\s+/g, '');
        const key = pure(text(v));
        const i = key ? categories.findIndex(c => pure(c) === key) : -1;
        return i >= 0 ? i : categories.findIndex(c => pure(c) === '其他工程');
    }

    function normalizeItem(it, i, categories) {
        const ok = it.ok && typeof it.ok === 'object' ? it.ok : {};
        const pin = Array.isArray(it.pin) && it.pin.length === 3 && it.pin.every(n => Number.isFinite(Number(n))) ? it.pin.map(Number) : null;
        return {
            code: text(it.code) || 'FF-' + String(i + 1).padStart(2, '0'),
            space: text(it.space), name: text(it.name),
            qty: num(it.qty, 1) || 1, unit: text(it.unit) || '件',
            size: value(it.size), material: value(it.material), brand: value(it.brand),
            category: categories[catIndexOf(it.category, categories)],
            fixed: it.fixed === true, basis: text(it.basis),
            cost: num(it.cost, 0),
            include: typeof it.include === 'boolean' ? it.include : it.fixed !== true,
            pin: pin && pin[1] >= 0 && pin[1] <= 1 && pin[2] >= 0 && pin[2] <= 1 ? pin : null,
            ok: Object.fromEntries(CHECKS.map(([k]) => [k, ok[k] === true]))
        };
    }

    function normalize(data, categories) {
        const src = Array.isArray(data) ? { items: data } : (data || {});
        if (!Array.isArray(src.items)) throw new Error('內容裡沒有清單（items）');
        const items = src.items.filter(it => it && typeof it === 'object' && text(it.name)).map((it, i) => normalizeItem(it, i, categories));
        if (!items.length) throw new Error('清單是空的');
        const materials = (Array.isArray(src.materials) ? src.materials : []).filter(m => m && text(m.name))
            .map(m => ({ name: text(m.name), hex: /^#[0-9a-f]{6}$/i.test(m.hex) ? m.hex : '', where: text(m.where) }));
        return { items, materials };
    }

    // 從整段回覆裡取出 JSON（容許前後有說明文字或 ``` 圍欄）
    function parse(str, categories) {
        const s = String(str || '');
        const starts = [s.indexOf('{'), s.indexOf('[')].filter(i => i >= 0);
        const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
        if (!starts.length || end < 0) throw new Error('找不到清單內容，請把整段複製過來');
        let data;
        try { data = JSON.parse(s.slice(Math.min(...starts), end + 1)); }
        catch { throw new Error('內容不完整，請重新複製整段'); }
        return normalize(data, categories);
    }

    function remark(it) {
        const part = (k, label) => it[k] ? it[k] + (it.ok[k] ? '' : '（未確認）') : (it.ok[k] ? '' : label + '未確認');
        return [it.code, part('size', '尺寸'), part('material', '材質'), part('brand', '品牌'), it.ok.qty ? '' : '數量未確認'].filter(Boolean).join('／');
    }

    // 轉成報價系統一列的資料
    const toQuoteItem = (it) => ({ range: it.space, name: it.name, unit: it.unit, qty: it.qty, cost: it.cost, remark: remark(it) });
    const unconfirmed = (it) => CHECKS.filter(([k]) => !it.ok[k]).length;

    return { CHECKS, normalize, parse, remark, toQuoteItem, unconfirmed, catIndexOf };
})();
