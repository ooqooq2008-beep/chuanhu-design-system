// 川互設計 - 效果圖轉軟裝清單
// 清單與圖片只存在這台裝置的瀏覽器，不寫雲端。
// 在 Claude 頁面裡開啟時可直接請 Claude 看圖；單獨開啟時改用「複製指令 → 貼回」。
(function () {
    'use strict';
    const categories = window.APP_CONFIG.categories;
    const $ = (id) => document.getElementById(id);
    const STORE = 'ffe_draft_v1';
    const MAX_IMAGES = 4;
    const state = { images: [], view: 0, items: [], materials: [], selected: -1, sample: false };
    let sampleFn = null, downloads = null, ctl = null;

    const PROMPT = `你是台灣室內設計公司的軟裝採購助理。請看附上的室內效果圖（多張時是同一個案子的不同角度，同一件物品只列一次），整理成 FF&E 軟裝清單。

規則：
1. 使用繁體中文、台灣用語。只列圖上看得到的東西，不要補圖上沒有的。
2. 活動家具、燈具、窗簾、地毯、家電、飾品、植栽列為 fixed:false。櫃體、木作、地板、輕鋼架燈盤、招牌等要現場施作或固定安裝的列為 fixed:true（這些通常已在工程報價內，標出來避免重複報價）。
3. 尺寸一律是估計值，用公分，寫成「約W180×D90×H75cm」。優先用已知尺寸推算，沒有就用常見規格（椅面高 45、桌高 75、門高 210）推。推不出來就留空字串。
4. 材質寫「看起來像」的材質與顏色，例如「淺橡木紋木皮」。
5. 品牌：只有圖上看得到標誌才寫，其他一律留空字串，不要猜品牌或型號。
6. 數量只算看得到的；被裁切或遮住就在 basis 說明。
7. category 只能從這些選：${categories.map(c => c.split('. ').pop()).join('、')}。活動家具、窗簾、地毯、飾品、植栽，以及立燈、檯燈等插電燈具用「軟裝工程」；要配線安裝的燈具用「水電工程」。
8. basis 用一句話寫尺寸和數量怎麼判斷的。
9. pin 是物品在圖上的中心位置 [第幾張圖（從 0 開始）, 由左到右 0–1, 由上到下 0–1]。
10. materials 列出 3–6 個主要材質，hex 是圖上看到的顏色。

只回傳一個 JSON，不要其他文字，格式：
{"items":[{"code":"FF-01","space":"接待區","name":"圓柱矮凳","qty":2,"unit":"張","size":"約Ø40×H45cm","material":"米白色布面","brand":"","category":"軟裝工程","fixed":false,"basis":"以椅面高 45 推算","pin":[0,0.3,0.7]}],"materials":[{"name":"淺橡木紋","hex":"#C9A06C","where":"櫃台、屋頂收邊"}]}`;
    const buildPrompt = () => PROMPT + ($('known').value.trim() ? '\n\n已知尺寸（以這個為準）：' + $('known').value.trim() : '');

    function el(tag, props, ...kids) {
        const n = document.createElement(tag);
        Object.entries(props || {}).forEach(([k, v]) => {
            if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
            else if (k in n && k !== 'list') n[k] = v;
            else n.setAttribute(k, v);
        });
        n.append(...kids.filter(k => k !== null && k !== undefined));
        return n;
    }
    function setStatus(msg, bad) { $('status').textContent = msg || ''; $('status').className = bad ? 'bad' : ''; }

    // ---------- 存在本機 ----------
    let saveTimer;
    function save() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            const base = { v: 2, items: state.items, materials: state.materials, known: $('known').value, sample: state.sample };
            try { localStorage.setItem(STORE, JSON.stringify({ ...base, images: state.images })); }
            catch { try { localStorage.setItem(STORE, JSON.stringify({ ...base, images: [] })); } catch { /* 無法儲存時照常使用 */ } }
        }, 300);
    }
    function restore() {
        try {
            const d = JSON.parse(localStorage.getItem(STORE));
            if (!d) return false;
            state.images = (d.images || []).filter(s => /^data:image\//.test(s));
            $('known').value = d.known || '';
            state.sample = d.sample === true;
            // 第 1 版還沒有軟裝工程，活動家具都放在其他工程，搬過來
            if (!d.v) (d.items || []).forEach(it => { if (!it.fixed && /其他工程$/.test(it.category)) it.category = '軟裝工程'; });
            if (d.items && d.items.length) load(d); else render();
            return state.images.length > 0 || state.items.length > 0;
        } catch { return false; }
    }
    function load(data) {
        const r = window.FFE.normalize(data, categories);
        state.items = r.items; state.materials = r.materials; state.selected = -1;
        render(); save();
    }

    // ---------- 圖片 ----------
    async function shrink(file) {
        const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const c = el('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(bmp, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', .85);
    }
    async function addFiles(files) {
        const list = [...files].filter(f => f.type.startsWith('image/'));
        if (!list.length) return setStatus('請選 JPG、PNG 或 WebP 圖檔。', true);
        // 已有清單時放新圖＝開始新的一份，避免新圖配到舊清單
        if (state.items.length && !(await ask('開始新的一份？', '目前的清單會被清掉。要保留的話，先存成 CSV。', '清掉並放新圖'))) return;
        if (state.items.length) { state.images = []; state.items = []; state.materials = []; state.sample = false; $('known').value = ''; }
        let failed = 0;
        for (const f of list.slice(0, MAX_IMAGES - state.images.length)) {
            try { state.images.push(await shrink(f)); } catch { failed++; }
        }
        state.view = 0; state.selected = -1;
        render(); save();
        setStatus(failed ? failed + ' 張圖打不開，請改存 JPG 再試。' : '', failed > 0);
    }
    const toBlob = (dataUrl) => {
        const bytes = atob(dataUrl.split(',')[1]);
        return new Blob([Uint8Array.from(bytes, c => c.charCodeAt(0))], { type: dataUrl.slice(5, dataUrl.indexOf(';')) });
    };

    // ---------- 請 Claude 判讀 ----------
    const ERR = {
        not_granted: '沒有允許使用 Claude。可以改用下面的「改用 Claude 對話判讀」。',
        rate_limited: '目前用量已到上限，請晚點再試。',
        image_rejected: '這張圖無法讀取，請換一張 JPG 或 PNG。',
        invalid_json: '這次回覆不完整，請再按一次。',
        session_expired: '登入已過期，請重新登入 Claude 後再試。'
    };
    async function askClaude() {
        if (state.items.length && !(await ask('重新整理？', '目前的清單和已核實的內容會被取代。', '重新整理'))) return;
        ctl = new AbortController();
        $('btnStop').hidden = false; $('btnAsk').disabled = true;
        setStatus('判讀中，通常需要一兩分鐘…');
        try {
            const data = await sampleFn.json(buildPrompt(), { images: state.images.map(toBlob), signal: ctl.signal, modelTier: 'complex', cache: false });
            state.sample = false;
            load(data);
            setStatus('整理好了，請逐項核實。');
        } catch (e) {
            setStatus(e.code === 'cancelled' ? '已停止。' : (ERR[e.code] || '判讀失敗，請再試一次。'), e.code !== 'cancelled');
        } finally {
            $('btnStop').hidden = true; renderAsk();
        }
    }
    function renderAsk() { $('btnAsk').disabled = !sampleFn || !state.images.length; }

    // ---------- 畫面 ----------
    function select(i, scroll) {
        state.selected = i;
        const pin = state.items[i] && state.items[i].pin;
        if (pin && state.images[pin[0]]) state.view = pin[0];
        renderStage();
        document.querySelectorAll('.item').forEach((n, k) => n.classList.toggle('on', k === i));
        if (scroll) $('list').children[i].scrollIntoView({ block: 'center' });
    }
    function renderStage() {
        const src = state.images[state.view];
        $('stage').replaceChildren(...(src ? [el('img', { src, alt: '效果圖 ' + (state.view + 1) })] : []),
            ...(src ? state.items.map((it, i) => it.pin && it.pin[0] === state.view
                ? el('button', { className: 'pin' + (i === state.selected ? ' on' : ''), style: `left:${it.pin[1] * 100}%;top:${it.pin[2] * 100}%`, title: it.name, onclick: () => select(i, true) }, it.code.replace(/^FF-0?/, '')) : null).filter(Boolean) : []));
        $('thumbs').replaceChildren(...(state.images.length > 1 ? state.images.map((s, i) =>
            el('button', { 'aria-pressed': String(i === state.view), 'aria-label': '看第 ' + (i + 1) + ' 張', onclick: () => { state.view = i; renderStage(); } }, el('img', { src: s, alt: '' }))) : []));
    }
    function renderTotals() {
        const on = state.items.filter(it => it.include);
        const open = on.reduce((n, it) => n + window.FFE.unconfirmed(it), 0);
        const noCost = on.filter(it => !it.cost).length;
        $('count').textContent = state.items.length ? `帶入 ${on.length} 項，${open} 處未確認，${noCost} 項沒填成本` : '';
        ['btnCsv', 'btnTsv', 'btnCopy'].forEach(id => { $(id).disabled = id === 'btnCsv' ? !state.items.length : !on.length; });
        const fixed = state.items.filter(it => it.fixed).length;
        $('summary').replaceChildren(...(state.items.length
            ? [el('b', {}, `共 ${state.items.length} 項${state.sample ? '（範例）' : ''}`),
                `尺寸、材質、品牌、數量都是看圖判讀，核實後點「未確認」改成已確認。${fixed ? `有 ${fixed} 項是現場施作，可能已在工程報價內，預設不帶入。` : ''}`]
            : [el('b', {}, '還沒有清單'), '先放一張效果圖，再按「整理成清單」。']));
    }
    function cell(it, key, label, cls, input, checkable) {
        const wrap = el('div', { className: 'cell ' + cls });
        const top = el('div', { className: 'top' }, el('label', { htmlFor: input.id }, label));
        if (checkable) {
            const b = el('button', { className: 'chk' });
            const paint = () => { b.textContent = it.ok[key] ? '✓ 已確認' : '未確認'; b.setAttribute('aria-pressed', String(it.ok[key])); };
            b.addEventListener('click', () => { it.ok[key] = !it.ok[key]; paint(); renderTotals(); save(); });
            // 自己改過的值就當作已核實
            input.addEventListener('change', () => { it.ok[key] = true; paint(); renderTotals(); save(); });
            paint(); top.append(b);
        }
        wrap.append(top, input);
        return wrap;
    }
    function renderItem(it, i) {
        const field = (key, extra) => el('input', { id: `f-${i}-${key}`, value: it[key], oninput: (e) => { it[key] = e.target.value; renderTotals(); save(); }, ...extra });
        const number = (key, extra) => field(key, { type: 'number', min: '0', inputMode: 'decimal', oninput: (e) => { it[key] = Math.max(0, parseFloat(e.target.value) || 0); renderTotals(); save(); }, ...extra });
        const cat = el('select', { id: `f-${i}-cat`, onchange: (e) => { it.category = e.target.value; save(); } },
            ...categories.map(c => el('option', { value: c, selected: c === it.category }, c)));
        const box = el('input', { type: 'checkbox', checked: it.include });
        const node = el('article', { className: 'item' + (it.include ? '' : ' off'), onfocusin: () => { if (state.selected !== i) select(i); } },
            el('div', { className: 'head' },
                el('label', {}, box, it.code),
                it.fixed ? el('span', { className: 'fixed' }, '現場施作，留意重複報價') : null,
                el('button', { onclick: () => { state.items.splice(i, 1); state.selected = -1; render(); save(); } }, '刪除')),
            cell(it, 'name', '品名', 'c6 wide', field('name')),
            cell(it, 'space', '空間', 'c6 wide', field('space')),
            cell(it, 'size', '尺寸', 'c6 wide', field('size', { placeholder: '判讀不出來，請補' }), true),
            cell(it, 'material', '材質', 'c6 wide', field('material', { placeholder: '判讀不出來，請補' }), true),
            cell(it, 'brand', '品牌／型號', 'c6 wide', field('brand', { placeholder: '圖上看不出來' }), true),
            cell(it, 'qty', '數量', 'c3', number('qty', { step: 'any' }), true),
            cell(it, 'unit', '單位', 'c3', field('unit')),
            cell(it, 'category', '帶入報價類別', 'c6 wide', cat),
            cell(it, 'cost', '單價成本（元）', 'c6 wide', number('cost', { value: it.cost || '', placeholder: '待詢價' })),
            it.basis ? el('p', { className: 'basis' }, '判讀依據：' + it.basis) : null);
        box.addEventListener('change', () => { it.include = box.checked; node.classList.toggle('off', !it.include); renderTotals(); save(); });
        return node;
    }
    function render() {
        if (state.view >= state.images.length) state.view = 0;
        renderStage(); renderTotals(); renderAsk();
        $('swatches').replaceChildren(...state.materials.map(m => {
            const chip = el('i'); if (m.hex) chip.style.background = m.hex;
            return el('div', { className: 'sw' }, chip, el('b', {}, m.name), el('span', {}, m.where));
        }));
        $('list').replaceChildren(...state.items.map(renderItem));
    }

    // ---------- 對話框與複製 ----------
    function openDialog(title, msg, ...body) {
        $('dlgTitle').textContent = title; $('dlgText').textContent = msg;
        $('dlgBody').replaceChildren(...body);
        if (!$('dlg').open) $('dlg').showModal();
    }
    function ask(title, msg, yes) {
        return new Promise(resolve => {
            let answer = false;
            openDialog(title, msg, el('button', { className: 'primary', onclick: () => { answer = true; $('dlg').close(); } }, yes));
            $('dlg').addEventListener('close', () => resolve(answer), { once: true });
        });
    }
    async function copy(str, title, msg) {
        try { await navigator.clipboard.writeText(str); openDialog('已複製' + title, msg); }
        catch {
            const t = el('textarea', { rows: 6, readOnly: true, value: str });
            openDialog('請手動複製' + title, '瀏覽器不讓網頁直接複製，請全選下面內容複製。' + msg, t);
            t.select();
        }
    }
    const included = () => state.items.filter(it => it.include);

    $('btnCopy').addEventListener('click', () => copy(JSON.stringify({ items: included().map(({ pin, ...it }) => it) }), '軟裝清單',
        '到報價單裡按「匯入軟裝清單」貼上，會自動分到各工程類別。'));

    // 對應報價系統「從 Excel 貼上」的 A–P 欄：A 範圍、C 工項、D 單位、E 數量、H 備註、O 單價成本
    function toTsv(items) {
        const clean = (v) => String(v).replace(/[\t\r\n]+/g, ' ').replace(/"/g, '″');
        return items.map(it => {
            const q = window.FFE.toQuoteItem(it), c = Array(15).fill('');
            c[0] = q.range; c[2] = q.name; c[3] = q.unit; c[4] = q.qty; c[7] = q.remark; c[14] = q.cost || '';
            return c.map(clean).join('\t');
        }).join('\n');
    }
    $('btnTsv').addEventListener('click', () => {
        const groups = categories.map(c => ({ c, items: included().filter(it => it.category === c) })).filter(g => g.items.length);
        openDialog('複製哪一類？', '到報價單同一個工程類別，按「從 Excel 貼上」貼進去。一次貼一類。報價單裡還沒有「軟裝工程」時，先貼到「其他工程」。',
            ...groups.map(g => el('button', { onclick: () => copy(toTsv(g.items), g.c, `到報價單的「${g.c}」按「從 Excel 貼上」。`) }, `${g.c}（${g.items.length} 項）`)));
    });
    $('btnCsv').addEventListener('click', async () => {
        // 開頭是 = + - @ 的內容加單引號，避免 Excel 當成公式
        const esc = (v) => '"' + String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""') + '"';
        const mark = (it, k) => it.ok[k] ? '已確認' : '未確認';
        const head = ['編號', '空間', '品名', '數量', '單位', '尺寸', '材質', '品牌', '報價類別', '單價成本', '現場施作', '帶入報價', '尺寸核實', '材質核實', '品牌核實', '數量核實', '判讀依據'];
        const rows = state.items.map(it => [it.code, it.space, it.name, it.qty, it.unit, it.size, it.material, it.brand, it.category, it.cost || '', it.fixed ? '是' : '', it.include ? '是' : '',
            mark(it, 'size'), mark(it, 'material'), mark(it, 'brand'), mark(it, 'qty'), it.basis]);
        const data = '\uFEFF' + [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
        if (downloads) {
            try { await downloads.save({ filename: '軟裝清單.csv', data }); } catch { setStatus('沒有存檔。'); }
            return;
        }
        const a = el('a', { href: URL.createObjectURL(new Blob([data], { type: 'text/csv;charset=utf-8' })), download: '軟裝清單.csv' });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });

    // ---------- 事件 ----------
    $('fileInput').addEventListener('change', async (e) => { const f = [...e.target.files]; e.target.value = ''; await addFiles(f); });
    ['dragover', 'dragleave', 'drop'].forEach(t => document.addEventListener(t, (e) => {
        e.preventDefault();
        $('drop').classList.toggle('over', t === 'dragover');
        if (t === 'drop' && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    }));
    $('known').addEventListener('input', save);
    $('btnAsk').addEventListener('click', askClaude);
    $('btnStop').addEventListener('click', () => ctl && ctl.abort());
    $('btnPrompt').addEventListener('click', () => copy(buildPrompt(), '判讀指令', '連同效果圖一起貼給 Claude。'));
    $('btnPaste').addEventListener('click', async () => {
        try {
            const r = window.FFE.parse($('paste').value, categories);
            if (state.items.length && !(await ask('換成新的清單？', '目前的清單會被取代。', '換成新的'))) return;
            state.sample = false; load(r); $('paste').value = '';
            setStatus('已載入，請逐項核實。');
        } catch (e) { setStatus(e.message, true); }
    });
    $('btnAdd').addEventListener('click', () => {
        const used = state.items.map(it => parseInt(it.code.replace(/\D/g, ''), 10) || 0);
        const code = 'FF-' + String(Math.max(0, ...used) + 1).padStart(2, '0');
        state.items.push(window.FFE.normalize({ items: [{ code, name: '新項目' }] }, categories).items[0]);
        render(); save();
        $(`f-${state.items.length - 1}-name`).select();
    });
    $('dlgClose').addEventListener('click', () => $('dlg').close());

    // ---------- 啟動 ----------
    const inClaude = !!(window.claude && window.claude.use);
    $('homeLink').hidden = inClaude;
    render();
    const had = restore();
    if (inClaude) {
        window.claude.use('downloads').then(d => { downloads = d; }).catch(() => {});
        window.claude.use('sample').then(async s => {
            const caps = s && await s.limits().catch(() => null);
            if (caps && caps.images) sampleFn = s; else $('manual').open = true;
            renderAsk();
        }).catch(() => { $('manual').open = true; });
        // 範例只隨 Claude 頁面發佈，不放進 repo
        if (!had) fetch('sample/sample.json').then(r => r.ok ? r.json() : null).then(async d => {
            if (!d || state.items.length || state.images.length) return;
            for (const src of d.images) state.images.push(await shrink(await (await fetch(src)).blob()));
            state.sample = true; load(d);
        }).catch(() => {});
    } else {
        $('btnAsk').hidden = true; $('manual').open = true;
    }
})();
