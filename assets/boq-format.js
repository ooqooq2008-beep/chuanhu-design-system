// 川互設計 - 標單格式（boq.html 與報價系統共用）
// 負責：檢查 AI 回傳的 JSON、照計算式重算數量、組成報價單備註。
// 數量一律由程式照計算式算，不採用 AI 自己寫的答案；沒核實前備註帶「未確認」。
window.BOQ = (function () {
    'use strict';
    const CHECKS = [['qty', '數量'], ['spec', '規格']];
    const SOURCES = ['圖面標註', '圖面表格', '數圖面符號', '推估'];
    const text = (v) => String(v ?? '').replace(/[\s\u3000]+/g, ' ').trim();
    const value = (v) => { const s = text(v); return /^(未確認|不明|待選|無|N\/?A|-|—)$/i.test(s) ? '' : s; };
    const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

    // 四則運算（含括號、× ÷）。看不懂就回傳 null，不用 eval
    function calc(expr) {
        const s = String(expr ?? '').normalize('NFKC').replace(/[×xX✕]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/\s+/g, '');
        if (!s || !/^[\d.+\-*/()]+$/.test(s)) return null;
        let i = 0;
        function factor() {
            if (s[i] === '-') { i++; return -factor(); }
            if (s[i] === '(') {
                i++;
                const v = sum();
                if (s[i++] !== ')') throw 0;
                return v;
            }
            const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
            if (!m) throw 0;
            i += m[0].length;
            return parseFloat(m[0]);
        }
        function product() {
            let v = factor();
            while (s[i] === '*' || s[i] === '/') v = s[i++] === '*' ? v * factor() : v / factor();
            return v;
        }
        function sum() {
            let v = product();
            while (s[i] === '+' || s[i] === '-') v = s[i++] === '+' ? v + product() : v - product();
            return v;
        }
        try {
            const v = sum();
            return i === s.length && Number.isFinite(v) && v >= 0 ? v : null;
        } catch { return null; }
    }

    function box(b) {
        if (!Array.isArray(b) || b.length !== 4) return null;
        const n = b.map(Number);
        if (!n.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) return null;
        const r = [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
        return r[2] - r[0] > .004 && r[3] - r[1] > .004 ? r : null;
    }

    function normalizeItem(it, categories) {
        const ok = it.ok && typeof it.ok === 'object' ? it.ok : {};
        const formula = text(it.formula), result = calc(formula);
        const said = it.qty === null || it.qty === undefined || it.qty === '' ? null : Number(it.qty);
        const src = SOURCES.includes(text(it.src)) ? text(it.src) : '推估';
        const out = {
            name: text(it.name), area: text(it.area), unit: text(it.unit) || '式',
            formula: formula || (Number.isFinite(said) && said !== null ? String(said) : ''),
            spec: value(it.spec), basis: text(it.basis), src,
            category: categories[window.FFE.catIndexOf(it.category, categories)],
            sheet: Number.isInteger(it.sheet) && it.sheet >= 0 ? it.sheet : 0,
            sheetNo: text(it.sheetNo), box: box(it.box),
            include: it.include !== false,
            ok: Object.fromEntries(CHECKS.map(([k]) => [k, ok[k] === true])),
            // AI 自己寫的答案和計算式對不起來時留下來提醒
            said: typeof it.said === 'number' ? it.said : null
        };
        if (out.said === null && Number.isFinite(said) && said !== null && result !== null && Math.abs(said - result) > Math.max(.02, result * .01)) out.said = said;
        return out;
    }

    // 沒有可用的計算式時是 0，不猜
    const qty = (it) => { const v = calc(it.formula); return v === null ? 0 : round(v); };

    function normalize(data, categories) {
        const src = Array.isArray(data) ? { items: data } : (data || {});
        if (!Array.isArray(src.items)) throw new Error('內容裡沒有標單項目（items）');
        const list = (v) => (Array.isArray(v) ? v : []);
        return {
            items: src.items.filter(it => it && typeof it === 'object' && text(it.name)).map(it => normalizeItem(it, categories)),
            sheets: list(src.sheets || (src.sheet ? [src.sheet] : [])).map(s => ({ no: text(s && s.no), title: text(s && s.title) })),
            facts: list(src.facts).map(text).filter(Boolean),
            missing: list(src.missing).map(m => m && typeof m === 'object' ? { sheet: Number.isInteger(m.sheet) ? m.sheet : 0, text: text(m.text) } : { sheet: 0, text: text(m) }).filter(m => m.text)
        };
    }

    // 從整段回覆裡取出 JSON（容許前後有說明文字或 ``` 圍欄）
    function parse(str, categories) {
        const s = String(str || '');
        const start = s.indexOf('{'), end = s.lastIndexOf('}');
        if (start < 0 || end < start) throw new Error('找不到標單內容，請把整段複製過來');
        let data;
        try { data = JSON.parse(s.slice(start, end + 1)); }
        catch { throw new Error('內容不完整，請重新複製整段'); }
        const r = normalize(data, categories);
        if (!r.items.length) throw new Error('標單是空的');
        return r;
    }

    function remark(it) {
        return [it.spec ? it.spec + (it.ok.spec ? '' : '（未確認）') : (it.ok.spec ? '' : '規格未確認'),
            it.ok.qty ? '' : '數量未確認', it.sheetNo ? '圖號 ' + it.sheetNo : ''].filter(Boolean).join('／');
    }
    // 轉成報價系統一列的資料；成本不由 AI 填
    const toQuoteItem = (it) => ({ range: it.area, name: it.name, unit: it.unit, qty: qty(it), cost: 0, remark: remark(it) });
    const unconfirmed = (it) => CHECKS.filter(([k]) => !it.ok[k]).length;

    // 對應報價系統「從 Excel 貼上」的欄位：A 範圍、C 工項、D 單位、E 數量、H 備註、O 單價成本
    function toTsv(items) {
        const clean = (v) => String(v).replace(/[\t\r\n]+/g, ' ').replace(/"/g, '″');
        return items.map(it => {
            const q = toQuoteItem(it), c = Array(15).fill('');
            c[0] = q.range; c[2] = q.name; c[3] = q.unit; c[4] = q.qty; c[7] = q.remark;
            return c.map(clean).join('\t');
        }).join('\n');
    }
    const isBoq = (str) => /"kind"\s*:\s*"boq"/.test(String(str || ''));
    const pack = (items) => JSON.stringify({ kind: 'boq', items: items.map(({ box, said, basis, ...it }) => it) });

    return { CHECKS, SOURCES, calc, qty, normalize, parse, remark, toQuoteItem, unconfirmed, toTsv, isBoq, pack };
})();
