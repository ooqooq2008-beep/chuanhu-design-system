// 川互設計 - 看圖面建標單
// 圖面與標單只存在這台裝置的瀏覽器（IndexedDB），不寫雲端。
// 在 Claude 頁面裡開啟時逐張請 Claude 看圖；單獨開啟時改用「複製指令 → 貼回」。
(function () {
    'use strict';
    const categories = window.APP_CONFIG.categories;
    const { calc, qty, CHECKS } = window.BOQ;
    const $ = (id) => document.getElementById(id);
    const MAX_SHEETS = 20, MAX_EDGE = 3000;
    // sheets: {src, no, title, done}；facts：前面圖面讀到、後面圖面會用到的尺寸
    const state = { sheets: [], view: 0, items: [], facts: [], missing: [], selected: -1, sample: false };
    let sampleFn = null, maxImages = 0, downloads = null, ctl = null, framing = -1;

    // ---------- 判讀指令 ----------
    const RULES = `規則：
1. 使用繁體中文、台灣用語。只列圖上畫了或寫了的工項，不要補圖上沒有的。
2. 每個工項要有 formula，只能有數字和 + - × ÷ 括號，不要寫單位或文字，程式會照著算。例如 566.5×436.5÷10000÷3.3058。圖面單位是 cm 時：坪＝長×寬÷10000÷3.3058，m²＝長×寬÷10000，m＝長度÷100，台尺＝長度÷30.3。
3. 尺寸優先用圖上標註的數字，不要從圖形比例量。數符號時分區相加，例如 4+2+2+4，並和圖上的表格互相核對；對不起來就在 basis 說明兩邊各是多少。
4. src 寫數量從哪裡來，只能是：圖面標註、圖面表格、數圖面符號、推估。
5. 算出來是淨量，不加損耗，不扣開口；圖上另外有寫時才照圖，並寫在 basis。
6. 缺條件就不要硬算：例如牆高沒標，就先列長度（m），並在 missing 寫「牆高沒標，算不出面積」。圖上沒寫是新作還是既有的東西（例如門窗），不列入 items，寫在 missing。
7. spec 只寫圖上有的材質、尺寸、工法；沒寫就留空字串。不要猜品牌、型號、價格。
8. 活動家具、家電不列。
9. category 只能從這些選：${categories.map(c => c.split('. ').pop()).join('、')}。
10. box 是這個工項在圖上最能說明它的範圍 [左, 上, 右, 下]，以整張圖的寬、高為 1；要包含圖形和它的編號或尺寸。
11. basis 用一句話寫計算式裡每個數字是什麼。
12. 同一種材料、做法、單位的可以跨空間合併成一項，area 寫清楚包含哪些空間。`;
    const ITEM = '{"name":"拋光石英磚鋪設","area":"客餐廳","unit":"坪","formula":"566.5×436.5÷10000÷3.3058","qty":7.48,"src":"圖面標註","spec":"60×60 拋光石英磚","category":"泥作工程","box":[0.16,0.42,0.44,0.73],"basis":"客餐廳淨長 566.5、淨寬 436.5"';
    const extra = () => ($('known').value.trim() ? '\n\n使用者補充的條件（以這個為準）：\n' + $('known').value.trim() : '')
        + ($('names').value.trim() ? '\n\n常用工項名稱（意思相同時，名稱和單位照這裡寫）：\n' + $('names').value.trim() : '');

    function promptForSheet(i, tiles) {
        const listed = state.items.filter(it => it.sheet !== i).map(it => `- ${it.name}｜${it.area}｜${it.sheetNo}`);
        return `你是台灣室內裝修公司的估算人員，正在看一套施工圖建立標單。這次只看其中一張圖。`
            + (tiles ? '附上的第 1 張是整張圖，第 2 到 5 張是同一張圖的左上、右上、左下、右下放大，用來看清楚小字，不要重複計算。box 以第 1 張為準。' : '')
            + `\n\n${RULES}\n13. facts 列出這張圖上、看其他圖時會用到的尺寸（各空間長寬、天花高度、牆長），每筆一句話，最多 20 筆。`
            + (state.facts.length ? '\n\n前面的圖已經讀到的尺寸：\n' + state.facts.slice(0, 80).map(f => '- ' + f).join('\n') : '')
            + (listed.length ? '\n\n其他圖已經列過的工項，同一件東西不要再列：\n' + listed.join('\n') : '')
            + extra()
            + `\n\n只回傳一個 JSON，不要其他文字。沒有工項時 items 給空陣列。格式：\n{"sheet":{"no":"A-04","title":"地坪圖"},"items":[${ITEM}}],"facts":["客餐廳 566.5×436.5"],"missing":["浴室壁磚高度沒標"]}`;
    }
    const promptForAll = () => `你是台灣室內裝修公司的估算人員。請看附上的整套施工圖，建立標單。圖面照附上的順序編號，第一張是 0。\n\n${RULES}\n13. sheet 是這個工項主要依據的圖是第幾張（從 0 開始），box 是在那張圖上的位置。同一件東西出現在好幾張圖時只列一次。`
        + extra()
        + `\n\n只回傳一個 JSON，不要其他文字，格式：\n{"sheets":[{"no":"A-01","title":"平面配置圖"}],"items":[${ITEM},"sheet":0}],"missing":[{"sheet":0,"text":"門窗沒寫新作或既有"}]}`;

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
    const sheetName = (i) => { const s = state.sheets[i]; return s ? s.no || s.title || '第 ' + (i + 1) + ' 張' : ''; };

    // ---------- 存在本機 ----------
    const store = (mode, run) => new Promise((resolve, reject) => {
        const open = indexedDB.open('chuanhu_boq', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('draft');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const tx = open.result.transaction('draft', mode), req = run(tx.objectStore('draft'));
            tx.oncomplete = () => { open.result.close(); resolve(req.result); };
            tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error); };
        };
    });
    let saveTimer;
    function save() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            const { sheets, items, facts, missing, sample } = state;
            store('readwrite', s => s.put({ sheets, items, facts, missing, sample, known: $('known').value, names: $('names').value }, 'current'))
                .catch(() => setStatus('這個瀏覽器沒辦法暫存，離開前請先存成 CSV。', true));
        }, 300);
    }
    async function restore() {
        const d = await store('readonly', s => s.get('current')).catch(() => null);
        if (!d) return false;
        state.sheets = d.sheets || []; state.facts = d.facts || []; state.sample = d.sample === true;
        state.missing = d.missing || [];
        state.items = window.BOQ.normalize({ items: d.items || [] }, categories).items;
        $('known').value = d.known || ''; $('names').value = d.names || '';
        return state.sheets.length > 0 || state.items.length > 0;
    }

    // ---------- 圖面 ----------
    const images = new Map();
    function loadImage(src) {
        if (!images.has(src)) images.set(src, new Promise((resolve, reject) => {
            const im = new Image();
            im.onload = () => resolve(im); im.onerror = reject; im.src = src;
        }));
        return images.get(src);
    }
    const toCanvas = (w, h) => {
        const c = el('canvas', { width: Math.round(w), height: Math.round(h) });
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        return c;
    };
    async function shrink(file) {
        const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        const k = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
        const c = toCanvas(bmp.width * k, bmp.height * k);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', .88);
    }

    // ---------- PDF（用本站的 pdf.js 在瀏覽器裡逐頁畫成圖片） ----------
    const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    const baseName = (f) => f.name.replace(/\.\w+$/, '').slice(0, 20);
    let pdfLib = null;
    async function loadPdf(file) {
        const at = (p) => new URL('assets/pdfjs/' + p, document.baseURI).href;
        // 載入失敗不要記住，下次再試
        pdfLib = pdfLib || import(at('pdf.min.js')).catch(e => { pdfLib = null; throw e; });
        const lib = await pdfLib;
        lib.GlobalWorkerOptions.workerSrc = at('pdf.worker.min.js');
        return lib.getDocument({ data: await file.arrayBuffer(), cMapUrl: at('cmaps/'), cMapPacked: true, standardFontDataUrl: at('standard_fonts/'), wasmUrl: at('wasm/') });
    }
    // 「1-3, 6」→ [1, 2, 3, 6]；看不懂回傳 null
    function pagesOf(str, total) {
        const out = new Set();
        for (const part of str.normalize('NFKC').split(/[,、\s]+/).filter(Boolean)) {
            const m = /^(\d+)(?:[-~](\d+))?$/.exec(part);
            if (!m) return null;
            const a = Number(m[1]), z = Number(m[2] || m[1]);
            if (a < 1 || z > total || a > z) return null;
            for (let i = a; i <= z; i++) out.add(i);
        }
        return out.size ? [...out].sort((a, b) => a - b) : null;
    }
    function askPages(name, total, room) {
        return new Promise(resolve => {
            let answer = null;
            const input = el('input', { id: 'pages', value: '1-' + Math.min(total, room) }), warn = el('p', { role: 'alert' });
            openDialog('要放哪幾頁？', `${name} 有 ${total} 頁，還能放 ${room} 張。`, el('label', { className: 'fld', htmlFor: 'pages' }, '頁碼，例：1-3, 6'), input, warn,
                el('button', { className: 'primary', onclick: () => {
                    const p = pagesOf(input.value, total);
                    if (!p) { warn.textContent = '頁碼看不懂或超出範圍。'; return; }
                    if (p.length > room) { warn.textContent = `選了 ${p.length} 頁，最多 ${room} 頁。`; return; }
                    answer = p; $('dlg').close();
                } }, '放進來'));
            $('dlg').addEventListener('close', () => resolve(answer), { once: true });
        });
    }
    async function addPdf(file) {
        const task = await loadPdf(file);
        try {
            const pdf = await task.promise, total = pdf.numPages, room = MAX_SHEETS - state.sheets.length;
            const pages = total > room ? await askPages(file.name, total, room) : Array.from({ length: total }, (_, i) => i + 1);
            for (const [k, n] of (pages || []).entries()) {
                setStatus(`讀取 ${file.name}（${k + 1}／${pages.length} 頁）…`);
                const page = await pdf.getPage(n), size = page.getViewport({ scale: 1 });
                const viewport = page.getViewport({ scale: MAX_EDGE / Math.max(size.width, size.height) });
                const c = toCanvas(viewport.width, viewport.height);
                await page.render({ canvas: c, viewport }).promise;
                state.sheets.push({ src: c.toDataURL('image/jpeg', .88), no: '', title: `${baseName(file)} 第 ${n} 頁`, done: false });
                page.cleanup();
            }
        } finally { task.destroy(); }
    }

    function clearAll() {
        Object.assign(state, { sheets: [], view: 0, items: [], facts: [], missing: [], selected: -1, sample: false });
        images.clear();
    }
    let adding = false;
    async function addFiles(files) {
        const all = [...files], list = all.filter(f => isPdf(f) || /^image\/(jpeg|png|webp)$/.test(f.type));
        if (ctl) return setStatus('看圖中，等這次完成或先按停止，再加圖。', true);
        if (adding) return setStatus('上一批還在讀，請等一下。', true);
        if (!list.length) return setStatus('請選 PDF、JPG、PNG 或 WebP。', true);
        adding = true; renderAsk();
        if (state.sample) clearAll();
        const problems = [];
        let over = 0;
        for (const f of list) {
            if (state.sheets.length >= MAX_SHEETS) { over++; continue; }
            setStatus(`讀取 ${f.name}…`);
            try {
                if (isPdf(f)) await addPdf(f);
                else state.sheets.push({ src: await shrink(f), no: '', title: baseName(f), done: false });
            } catch (e) {
                problems.push(e && e.name === 'PasswordException' ? `${f.name} 有密碼，請先解除密碼。` : `${f.name} 打不開。`);
            }
        }
        adding = false;
        render(); save();
        if (over) problems.push(`最多 ${MAX_SHEETS} 張，有 ${over} 個檔案沒放進來。`);
        setStatus(problems.join(''), problems.length > 0);
    }
    async function removeSheet(i) {
        const n = state.items.filter(it => it.sheet === i).length;
        if (!(await ask('移除 ' + sheetName(i) + '？', n ? `這張圖建出來的 ${n} 個工項也會一起刪掉。` : '', '移除'))) return;
        state.sheets.splice(i, 1);
        const shift = (list) => list.filter(x => x.sheet !== i).map(x => ({ ...x, sheet: x.sheet > i ? x.sheet - 1 : x.sheet }));
        state.items = shift(state.items); state.missing = shift(state.missing); state.selected = -1;
        render(); save();
    }

    // ---------- 請 Claude 看圖 ----------
    const ERR = {
        not_granted: '沒有允許使用 Claude。可以改用下面的「改用 Claude 對話判讀」。',
        rate_limited: '目前用量已到上限，請晚點再按一次，會從還沒看的圖接著做。',
        image_rejected: '這張圖無法讀取，請換一張 JPG 或 PNG。',
        invalid_json: '這張的回覆不完整，請再按一次，會從這張接著做。',
        session_expired: '登入已過期，請重新登入 Claude 後再試。'
    };
    const toBlob = (c) => new Promise((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error('圖檔轉換失敗')), 'image/jpeg', .9));
    // 平台會把每張圖縮到約 1.2 百萬畫素，A3 小字會糊，所以另外切四塊放大（邊緣重疊一點）
    async function piecesOf(src) {
        const im = await loadImage(src), w = im.naturalWidth, h = im.naturalHeight;
        const cut = (x, y, k) => {
            const c = el('canvas', { width: Math.round(w * k), height: Math.round(h * k) });
            c.getContext('2d').drawImage(im, w * x, h * y, w * k, h * k, 0, 0, c.width, c.height);
            return toBlob(c);
        };
        const spots = [[0, 0, 1]];
        if (maxImages >= 5) spots.push([0, 0, .55], [.45, 0, .55], [0, .45, .55], [.45, .45, .55]);
        return Promise.all(spots.map(s => cut(...s)));
    }
    async function readSheet(i) {
        const pics = await piecesOf(state.sheets[i].src);
        const data = await sampleFn.json(promptForSheet(i, pics.length > 1), { images: pics, signal: ctl.signal, modelTier: 'complex', cache: false });
        const r = window.BOQ.normalize(data, categories);
        const s = state.sheets[i];
        if (r.sheets[0]) { s.no = r.sheets[0].no || s.no; s.title = r.sheets[0].title || s.title; }
        state.items = state.items.filter(it => it.sheet !== i).concat(r.items.map(it => ({ ...it, sheet: i, sheetNo: s.no })));
        state.missing = state.missing.filter(m => m.sheet !== i).concat(r.missing.map(m => ({ sheet: i, text: m.text })));
        state.facts = [...new Set(state.facts.concat(r.facts.map(f => (s.no ? s.no + '：' : '') + f)))];
        s.done = true;
    }
    async function askClaude() {
        let todo = state.sheets.map((s, i) => s.done ? -1 : i).filter(i => i >= 0);
        if (!todo.length) {
            if (!(await ask('重看 ' + sheetName(state.view) + '？', '這張圖的工項和已核實的內容會被取代，其他圖不動。', '重看這張'))) return;
            todo = [state.view];
        }
        ctl = new AbortController();
        $('btnStop').hidden = false; state.sample = false;
        render();
        try {
            for (const [k, i] of todo.entries()) {
                setStatus(`看 ${sheetName(i)} 中（${k + 1}／${todo.length}），每張通常要一兩分鐘…`);
                await readSheet(i);
                state.view = i; state.selected = -1;
                render(); save();
            }
            setStatus('圖都看完了，請逐項核實數量和規格。');
        } catch (e) {
            setStatus(e.code === 'cancelled' ? '已停止，看完的圖都有保留。' : (ERR[e.code] || '看圖失敗，請再按一次，會從這張接著做。'), e.code !== 'cancelled');
        } finally {
            ctl = null; $('btnStop').hidden = true; render();
        }
    }
    function renderAsk() {
        const left = state.sheets.filter(s => !s.done).length;
        $('btnAsk').disabled = !sampleFn || !state.sheets.length || !!ctl || adding;
        $('btnAsk').textContent = left ? `看 ${left} 張圖建標單` : state.sheets.length ? '重看這張圖' : '建標單';
    }

    // ---------- 畫面 ----------
    async function drawShot(canvas, it, big) {
        const s = state.sheets[it.sheet];
        if (!s || !it.box) return;
        const im = await loadImage(s.src).catch(() => null);
        if (!im) return;
        const w = im.naturalWidth, h = im.naturalHeight, [x0, y0, x1, y1] = it.box;
        // 小符號四周多留一點，看得出在哪個位置
        const pad = Math.max(.012, (x1 - x0) * .06, (.16 - (x1 - x0)) / 2);
        const sx = Math.max(0, x0 - pad) * w, sy = Math.max(0, y0 - pad) * h;
        const sw = Math.min(1, x1 + pad) * w - sx, sh = Math.min(1, y1 + pad) * h - sy;
        const k = Math.min(1, (big ? 1600 : 700) / Math.max(sw, sh));
        canvas.width = Math.max(1, Math.round(sw * k)); canvas.height = Math.max(1, Math.round(sh * k));
        const g = canvas.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(im, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        g.strokeStyle = '#c2570c'; g.lineWidth = Math.max(2, canvas.width / 300);
        g.strokeRect((x0 * w - sx) * k, (y0 * h - sy) * k, (x1 - x0) * w * k, (y1 - y0) * h * k);
    }
    const cardOf = (i) => document.querySelector(`.item[data-i="${i}"]`);
    function select(i, scroll) {
        state.selected = i;
        const it = state.items[i];
        if (it && state.sheets[it.sheet]) state.view = it.sheet;
        renderStage();
        document.querySelectorAll('.item').forEach(n => n.classList.toggle('on', Number(n.dataset.i) === i));
        if (scroll && cardOf(i)) cardOf(i).scrollIntoView({ block: 'center' });
    }
    function renderStage() {
        const s = state.sheets[state.view];
        const place = ([x0, y0, x1, y1]) => `left:${x0 * 100}%;top:${y0 * 100}%;width:${(x1 - x0) * 100}%;height:${(y1 - y0) * 100}%`;
        $('stage').className = framing >= 0 ? 'framing' : '';
        $('frameHint').hidden = framing < 0;
        $('stage').replaceChildren(...(s ? [el('img', { src: s.src, alt: sheetName(state.view) + ' ' + s.title, draggable: false }),
            ...state.items.map((it, i) => it.box && it.sheet === state.view
                ? el('button', { className: 'box' + (i === state.selected ? ' on' : ''), style: place(it.box), title: it.name, 'aria-label': it.name, onclick: () => select(i, true) }) : null).filter(Boolean)] : []));
        $('tabs').replaceChildren(...state.sheets.map((t, i) =>
            el('button', { 'aria-pressed': String(i === state.view), title: t.title, onclick: () => { state.view = i; framing = -1; renderStage(); renderAsk(); } }, sheetName(i) + (t.done ? '' : '（未看）'))),
        ...(s && !ctl ? [el('button', { onclick: () => removeSheet(state.view) }, '移除這張')] : []));
    }
    const included = () => state.items.filter(it => it.include);
    function renderTotals() {
        const on = included();
        const open = on.reduce((n, it) => n + window.BOQ.unconfirmed(it), 0), none = on.filter(it => !qty(it)).length;
        $('count').textContent = state.items.length ? `帶入 ${on.length} 項，${open} 處未確認${none ? `，${none} 項沒有數量` : ''}` : '';
        ['btnCsv', 'btnReport', 'btnTsv', 'btnCopy'].forEach(id => { $(id).disabled = id === 'btnCsv' || id === 'btnReport' ? !state.items.length : !on.length; });
        const guess = state.items.filter(it => it.src === '推估').length;
        $('summary').replaceChildren(...(state.items.length
            ? [el('b', {}, `共 ${state.items.length} 項${state.sample ? '（範例，虛構案）' : ''}`),
                `數量由程式照計算式算出，但尺寸是看圖讀的，請對著截圖核實。${guess ? `有 ${guess} 項是推估，優先檢查。` : ''}`]
            : [el('b', {}, '還沒有標單'), '先放施工圖，再按「建標單」。']));
        $('missing').replaceChildren(...(state.missing.length ? [el('h2', {}, '圖上缺的資料'),
            el('ul', {}, ...state.missing.map(m => el('li', {}, (sheetName(m.sheet) ? sheetName(m.sheet) + '：' : '') + m.text)))] : []));
    }
    function cell(it, key, label, cls, input, checkable) {
        const top = el('div', { className: 'top' }, el('label', { htmlFor: input.id }, label));
        if (checkable) {
            const b = el('button', {});
            b.className = 'chk';
            const paint = () => { b.textContent = it.ok[key] ? '✓ 已確認' : '未確認'; b.setAttribute('aria-pressed', String(it.ok[key])); };
            b.addEventListener('click', () => { it.ok[key] = !it.ok[key]; paint(); renderTotals(); save(); });
            // 自己改過的值就當作已核實
            input.addEventListener('change', () => { it.ok[key] = true; paint(); renderTotals(); save(); });
            paint(); top.append(b);
        }
        return el('div', { className: 'cell ' + cls }, top, input);
    }
    function warnings(it, i) {
        const out = [];
        if (calc(it.formula) === null) out.push('計算式算不出來，數量先當 0。');
        else if (it.said !== null) out.push(`AI 原本寫 ${it.said}，照計算式是 ${qty(it)}，已改用計算式的結果。`);
        if (it.src === '推估') out.push('數量是推估，圖上沒有直接的依據。');
        const twin = state.items.find((o, k) => k !== i && o.name === it.name && o.area === it.area);
        if (twin) out.push(`和 ${twin.sheetNo || sheetName(twin.sheet)} 的項目同名同區域，可能重複。`);
        return out;
    }
    function renderItem(it, i) {
        const field = (key, more) => el('input', { id: `f-${i}-${key}`, value: it[key], oninput: (e) => { it[key] = e.target.value; renderTotals(); save(); }, ...more });
        const out = el('output', {}), warn = el('p', {});
        warn.className = 'warn';
        const paint = () => { out.textContent = `＝ ${qty(it)} ${it.unit}`; const w = warnings(it, i); warn.textContent = w.join(''); warn.hidden = !w.length; };
        const cat = el('select', { id: `f-${i}-cat`, onchange: (e) => { it.category = e.target.value; render(); select(i, true); save(); } },
            ...categories.map(c => el('option', { value: c, selected: c === it.category }, c)));
        const box = el('input', { type: 'checkbox', checked: it.include });
        const canvas = el('canvas', {});
        const node = el('article', { className: 'item' + (it.include ? '' : ' off') + (i === state.selected ? ' on' : ''), onfocusin: () => { if (state.selected !== i) select(i); } },
            el('div', { className: 'head' },
                el('label', {}, box, '帶入報價'),
                el('span', { className: 'no' }, [it.sheetNo || sheetName(it.sheet), it.src].filter(Boolean).join('，')),
                state.sheets.length ? el('button', { onclick: () => { framing = i; select(i); $('stage').scrollIntoView({ block: 'nearest' }); } }, it.box ? '重新框圖' : '框圖') : null,
                el('button', { onclick: () => { state.items.splice(i, 1); state.selected = -1; framing = -1; render(); save(); } }, '刪除')),
            it.box && state.sheets[it.sheet] ? el('button', { className: 'shot', 'aria-label': '放大看圖面截圖', onclick: () => {
                const big = el('canvas', {}); drawShot(big, it, true);
                openDialog(it.name, `${it.sheetNo || sheetName(it.sheet)}　${it.formula} ＝ ${qty(it)} ${it.unit}`, big);
            } }, canvas) : el('div', { className: 'shot' }),
            el('div', { className: 'fields' },
                cell(it, 'name', '品項名稱', 'f4', field('name')),
                cell(it, 'area', '區域', 'f2', field('area')),
                el('div', { className: 'calc' }, cell(it, 'qty', '數量計算式（也可以直接打數字）', '', field('formula', { id: `f-${i}-qty`, oninput: (e) => { it.formula = e.target.value; it.said = null; paint(); renderTotals(); save(); } }), true), out),
                cell(it, 'unit', '單位', 'f2', field('unit', { oninput: (e) => { it.unit = e.target.value; paint(); save(); } })),
                cell(it, 'category', '工程類別', 'f4', cat),
                cell(it, 'spec', '施工規格與範圍', 'f6', field('spec', { placeholder: '圖上沒寫，請補' }), true)),
            it.basis ? el('p', { className: 'basis' }, '數量依據：' + it.basis) : null, warn);
        node.dataset.i = i;
        paint(); drawShot(canvas, it);
        box.addEventListener('change', () => { it.include = box.checked; node.classList.toggle('off', !it.include); renderTotals(); save(); });
        return node;
    }
    function render() {
        if (state.view >= state.sheets.length) state.view = 0;
        renderStage(); renderTotals(); renderAsk();
        $('list').replaceChildren(...categories.flatMap(c => {
            const own = state.items.map((it, i) => [it, i]).filter(([it]) => it.category === c);
            return own.length ? [el('h2', {}, `${c}（${own.length} 項）`), ...own.map(([it, i]) => renderItem(it, i))] : [];
        }));
    }

    // ---------- 自己框圖 ----------
    let from = null, ghost = null;
    const spot = (e) => { const r = $('stage').getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
    $('stage').addEventListener('pointerdown', (e) => {
        if (framing < 0) return;
        e.preventDefault();
        from = spot(e); ghost = el('div', { className: 'box on' }); $('stage').append(ghost);
        $('stage').setPointerCapture(e.pointerId);
    });
    $('stage').addEventListener('pointermove', (e) => {
        if (!from) return;
        const p = spot(e);
        ghost.style.cssText = `left:${Math.min(from[0], p[0]) * 100}%;top:${Math.min(from[1], p[1]) * 100}%;width:${Math.abs(p[0] - from[0]) * 100}%;height:${Math.abs(p[1] - from[1]) * 100}%`;
    });
    $('stage').addEventListener('pointerup', (e) => {
        if (!from) return;
        const p = spot(e), b = [Math.min(from[0], p[0]), Math.min(from[1], p[1]), Math.max(from[0], p[0]), Math.max(from[1], p[1])];
        from = null; ghost.remove();
        if (b[2] - b[0] < .005 || b[3] - b[1] < .005) return;
        const i = framing, it = state.items[i];
        it.box = b; it.sheet = state.view; it.sheetNo = state.sheets[state.view].no;
        framing = -1; render(); select(i, true); save();
    });
    $('stage').addEventListener('pointercancel', () => { if (from) { from = null; ghost.remove(); } });
    $('btnFrameCancel').addEventListener('click', () => { framing = -1; renderStage(); });

    // ---------- 對話框與輸出 ----------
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
    async function saveFile(filename, data, type) {
        if (downloads) {
            try { await downloads.save({ filename, data }); } catch { setStatus('沒有存檔。'); }
            return;
        }
        const a = el('a', { href: URL.createObjectURL(new Blob([data], { type })), download: filename });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    // 依報價類別排序，順便給項次
    const ordered = () => categories.flatMap(c => state.items.filter(it => it.category === c));

    $('btnCopy').addEventListener('click', () => copy(window.BOQ.pack(included()), '標單', '到報價單裡按「匯入標單」貼上，會自動分到各工程類別。'));
    $('btnTsv').addEventListener('click', () => {
        const groups = categories.map(c => ({ c, items: included().filter(it => it.category === c) })).filter(g => g.items.length);
        openDialog('複製哪一類？', '到報價單同一個工程類別，按「從 Excel 貼上」貼進去。一次貼一類。',
            ...groups.map(g => el('button', { onclick: () => copy(window.BOQ.toTsv(g.items), g.c, `到報價單的「${g.c}」按「從 Excel 貼上」。`) }, `${g.c}（${g.items.length} 項）`)));
    });
    $('btnCsv').addEventListener('click', () => {
        // 開頭是 = + - @ 的內容加單引號，避免 Excel 當成公式
        const esc = (v) => '"' + String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""') + '"';
        const mark = (it, k) => it.ok[k] ? '已確認' : '未確認';
        const head = ['項次', '工程類別', '區域', '品項名稱', '單位', '數量', '未稅單價', '未稅金額', '施工規格與範圍', '圖號', '數量計算式', '數量依據', '數量來源', '數量核實', '規格核實', '帶入報價'];
        const rows = ordered().map((it, i) => [i + 1, it.category, it.area, it.name, it.unit, qty(it), '', '', it.spec, it.sheetNo || sheetName(it.sheet), it.formula, it.basis, it.src, mark(it, 'qty'), mark(it, 'spec'), it.include ? '是' : '']);
        saveFile('標單.csv', '\uFEFF' + [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
    });
    $('btnReport').addEventListener('click', async () => {
        const e = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
        const rows = [];
        for (const [i, it] of ordered().entries()) {
            const c = el('canvas', { width: 0, height: 0 });
            await drawShot(c, it);
            const w = warnings(it, state.items.indexOf(it));
            rows.push(`<tr><td>${i + 1}</td><td>${e(it.category)}</td><td><b>${e(it.name)}</b><br>${e(it.area)}<br>${e(it.spec || '規格未確認')}</td><td>${e(it.formula)}<br><b>＝ ${qty(it)} ${e(it.unit)}</b><br><small>${e(it.basis)}（${e(it.src)}）</small>${w.length ? `<br><small class="w">${e(w.join(''))}</small>` : ''}</td><td>${it.ok.qty ? '✓' : '□'} 數量<br>${it.ok.spec ? '✓' : '□'} 規格</td><td>${e(it.sheetNo || sheetName(it.sheet))}${c.width ? `<br><img alt="" src="${c.toDataURL('image/jpeg', .85)}">` : ''}</td></tr>`);
        }
        saveFile('標單檢查表.html', `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><title>標單檢查表</title><style>body{font:14px/1.5 "Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;margin:24px;color:#23282d;background:#fff}table{border-collapse:collapse;width:100%}th,td{border:1px solid #cfd4d9;padding:6px;text-align:left;vertical-align:top;overflow-wrap:anywhere}tr{break-inside:avoid}img{max-width:260px;max-height:200px;margin-top:4px}small{color:#59626b}.w{color:#9a4a00}@page{size:A4 landscape;margin:10mm}</style></head><body><h1>標單檢查表</h1><p>AI 看圖底稿，核實後才可報價。</p>${state.missing.length ? '<h2>圖上缺的資料</h2><ul>' + state.missing.map(m => `<li>${e(sheetName(m.sheet))}：${e(m.text)}</li>`).join('') + '</ul>' : ''}<table><thead><tr><th>項次</th><th>工程類別</th><th>品項、區域、規格</th><th>數量計算</th><th>核實</th><th>圖面</th></tr></thead><tbody>${rows.join('')}</tbody></table></body></html>`, 'text/html;charset=utf-8');
    });

    // ---------- 事件 ----------
    $('fileInput').addEventListener('change', async (e) => { const f = [...e.target.files]; e.target.value = ''; await addFiles(f); });
    ['dragover', 'dragleave', 'drop'].forEach(t => document.addEventListener(t, (e) => {
        e.preventDefault();
        $('drop').classList.toggle('over', t === 'dragover');
        if (t === 'drop' && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    }));
    ['known', 'names'].forEach(id => $(id).addEventListener('input', save));
    $('btnAsk').addEventListener('click', askClaude);
    $('btnStop').addEventListener('click', () => ctl && ctl.abort());
    $('btnPrompt').addEventListener('click', () => copy(promptForAll(), '判讀指令', '連同全部圖面照順序貼給 Claude。'));
    $('btnPaste').addEventListener('click', async () => {
        if (ctl) return setStatus('看圖中，等這次完成或先按停止，再載入。', true);
        try {
            const r = window.BOQ.parse($('paste').value, categories);
            if (state.items.length && !(await ask('換成新的標單？', '目前的標單會被取代，圖面保留。', '換成新的'))) return;
            r.sheets.forEach((s, i) => { if (state.sheets[i]) { state.sheets[i].no = s.no; state.sheets[i].title = s.title || state.sheets[i].title; } });
            state.sheets.forEach(s => { s.done = true; });
            state.items = r.items.map(it => ({ ...it, sheetNo: it.sheetNo || (r.sheets[it.sheet] || {}).no || '' }));
            state.missing = r.missing; state.sample = false; state.selected = -1; $('paste').value = '';
            render(); save();
            setStatus('已載入，請逐項核實。');
        } catch (e) { setStatus(e.message, true); }
    });
    $('btnAdd').addEventListener('click', () => {
        state.items.push({ ...window.BOQ.normalize({ items: [{ name: '新項目', formula: '1', src: '圖面標註' }] }, categories).items[0], sheet: state.view, sheetNo: (state.sheets[state.view] || {}).no || '' });
        const i = state.items.length - 1;
        render(); select(i, true); save();
        $(`f-${i}-name`).select();
    });
    $('dlgClose').addEventListener('click', () => $('dlg').close());

    // ---------- 啟動 ----------
    const inClaude = !!(window.claude && window.claude.use);
    $('homeLink').hidden = inClaude;
    if (inClaude) {
        window.claude.use('downloads').then(d => { downloads = d; }).catch(() => {});
        window.claude.use('sample').then(async s => {
            const caps = s && await s.limits().catch(() => null);
            if (caps && caps.images) { sampleFn = s; maxImages = caps.images.maxCount; } else $('manual').open = true;
            renderAsk();
        }).catch(() => { $('manual').open = true; });
    } else {
        $('btnAsk').hidden = true; $('manual').open = true;
    }
    restore().then(async had => {
        render();
        // 範例只隨 Claude 頁面發佈，不放進 repo
        if (had || !inClaude) return;
        const d = await fetch('sample/sample.json').then(r => r.ok ? r.json() : null).catch(() => null);
        if (!d || adding || state.sheets.length || state.items.length) return;
        const r = window.BOQ.normalize(d, categories);
        for (const [i, s] of r.sheets.entries()) state.sheets.push({ src: await shrink(await (await fetch(d.sheets[i].src)).blob()), ...s, done: true });
        state.items = r.items.map(it => ({ ...it, sheetNo: r.sheets[it.sheet].no }));
        state.missing = r.missing; state.sample = true;
        render();
    });
})();
