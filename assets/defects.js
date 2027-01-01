// 川互設計 - 平面圖記缺失
// 依賴：Vue 3、config.js、photo-core.js（讀拍攝時間、安全檔名）、defect-core.js；開 PDF 時才載入 pdf.js
// 資料（圖面、照片、缺失）存在這台裝置瀏覽器的 IndexedDB：不登入、不連 Firebase、不上傳。
(function () {
    'use strict';
    const { createApp, ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } = Vue;
    const C = window.DefectCore, P = window.PhotoCore;
    const COMPANY = window.APP_CONFIG.company.name;
    const PLAN_EDGE = 3600;    // 圖面長邊像素：A3 大約 220 dpi，也在 iPhone 畫布上限內
    const PHOTO_EDGE = 1600;
    const PDFJS = 'https://unpkg.com/pdfjs-dist@4.10.38/';
    const PDF_SRC = window.PDF_SRC || { lib: PDFJS + 'legacy/build/pdf.min.mjs', worker: PDFJS + 'legacy/build/pdf.worker.min.mjs' };
    const TRIAL = !!window.DEFECT_TRIAL;       // 網頁試用版：那個環境不能列印、不能下載
    const SAMPLE = window.DEFECT_SAMPLE || null;

    const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const pad = (n) => String(n).padStart(2, '0');
    const date = (t) => { const d = new Date(t); return t ? d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) : '日期未確認'; };
    const dateTime = (t) => { const d = new Date(t); return date(t) + (t ? ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : ''); };

    // ---------------- 本機資料庫 ----------------
    // cases：{ id, rev, updatedAt, backupAt, data }；blobs：圖面與照片
    const dbReady = new Promise((ok, no) => {
        const r = indexedDB.open('chuanhu_defects', 1);
        r.onupgradeneeded = () => { r.result.createObjectStore('cases', { keyPath: 'id' }); r.result.createObjectStore('blobs'); };
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
    });
    // fn 裡用 callback 接讀取結果，整筆交易完成才算存好
    const tx = async (mode, fn) => {
        const db = await dbReady;
        return new Promise((ok, no) => {
            const t = db.transaction(['cases', 'blobs'], mode), out = {};
            t.oncomplete = () => ok(out.value);
            t.onabort = () => no(out.error || t.error || new Error('存檔失敗'));
            fn(t.objectStore('cases'), t.objectStore('blobs'), out, (e) => { out.error = e; t.abort(); });
        });
    };
    const read = (store, key) => tx('readonly', (cases, blobs, out) => {
        const s = store === 'cases' ? cases : blobs;
        (key === undefined ? s.getAll() : s.get(key)).onsuccess = (e) => { out.value = e.target.result; };
    });

    // ---------------- 圖片、PDF ----------------
    const toBlob = (cv, type, q) => new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('圖片轉檔失敗')), type, q));
    async function shrink(file, edge, lossless) {
        const bmp = await createImageBitmap(file);
        const k = Math.min(1, edge / Math.max(bmp.width, bmp.height)), cv = document.createElement('canvas');
        cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
        const g = cv.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
        g.drawImage(bmp, 0, 0, cv.width, cv.height);
        bmp.close();
        return { blob: lossless ? await planBlob(cv) : await toBlob(cv, 'image/jpeg', 0.85), w: cv.width, h: cv.height };
    }
    // 線稿用 PNG 才清楚；彩現圖這類太大的改 JPEG
    async function planBlob(cv) {
        const png = await toBlob(cv, 'image/png');
        return png.size < 4e6 ? png : toBlob(cv, 'image/jpeg', 0.9);
    }
    let pdfLib = null;
    async function openPdf(file) {
        if (!pdfLib) { pdfLib = await import(PDF_SRC.lib); pdfLib.GlobalWorkerOptions.workerSrc = PDF_SRC.worker; }
        return pdfLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false,
            cMapUrl: PDFJS + 'cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS + 'standard_fonts/' }).promise;
    }
    async function pageCanvas(doc, no, edge) {
        const page = await doc.getPage(no), one = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: edge / Math.max(one.width, one.height) }), cv = document.createElement('canvas');
        cv.width = Math.round(viewport.width); cv.height = Math.round(viewport.height);
        await page.render({ canvasContext: cv.getContext('2d'), viewport, background: '#fff' }).promise;
        page.cleanup();
        return cv;
    }
    const dataUrl = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
    function fromDataUrl(s) {
        const m = /^data:(image\/(?:png|jpeg));base64,(.*)$/.exec(s || '');
        if (!m) throw new Error('備份檔裡有不是圖片的內容');
        const bin = atob(m[2]), u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return new Blob([u8], { type: m[1] });
    }

    createApp({
        setup() {
            const cases = ref([]), cur = ref(null), tab = ref('plan'), planId = ref(''), curId = ref('');
            const newName = ref(''), busy = ref(''), notice = ref(''), box = ref(null), big = ref(null), picker = ref(null), rep = ref(null);
            const f = reactive({ status: '', space: '', trade: '' }), withDone = ref(true), outTrade = ref('');
            const urls = reactive({}), view = reactive({ s: 1, x: 0, y: 0 }), moving = ref(false);
            const stage = ref(null), panel = ref(null), meta = reactive({ rev: 0, updatedAt: 0, backupAt: 0 });

            const fail = (what) => (e) => { busy.value = ''; notice.value = what + '：' + (e && e.message || e); };
            // 頁面內的確認框（有些手機瀏覽器環境會擋 confirm、prompt）
            const ask = (text, opt) => new Promise(done => {
                box.value = { text, ok: '確定', value: '', ...opt, done };
                nextTick(() => document.getElementById(box.value.input ? 'boxinput' : 'boxok').focus());
            });
            const answer = (yes) => { const b = box.value; box.value = null; b.done(yes ? (b.input ? b.value.trim() : true) : false); };

            // ---------------- 圖片網址快取 ----------------
            const loading = {};
            const loadUrl = (id) => (urls[id] ? Promise.resolve() : loading[id]) || (loading[id] = read('blobs', id).then(b => { if (b && !urls[id]) urls[id] = URL.createObjectURL(b); }));
            const src = (id) => { if (!urls[id]) loadUrl(id).catch(() => {}); return urls[id]; };
            const dropUrls = () => Object.keys(urls).forEach(id => { URL.revokeObjectURL(urls[id]); delete urls[id]; delete loading[id]; });

            // ---------------- 存檔 ----------------
            // 排隊一筆一筆存；同一案在別的分頁改過（rev 對不上）就不蓋掉它
            let chain = Promise.resolve(), savedJson = '', stale = false;
            const save = (put, del) => {
                const c = cur.value;
                chain = chain.catch(() => {}).then(() => {
                    const json = JSON.stringify(c), blobs = Object.entries(put || {});
                    if (json === savedJson && !blobs.length && !del) return;
                    if (stale) throw new Error('這一案在別的分頁改過，請重新整理再繼續');
                    const now = Date.now();
                    return tx('readwrite', (cs, bs, out, abort) => {
                        cs.get(c.id).onsuccess = (e) => {
                            const old = e.target.result;
                            if ((old ? old.rev : 0) !== meta.rev) { stale = true; return abort(new Error('這一案在別的分頁改過，請重新整理再繼續')); }
                            cs.put({ id: c.id, rev: meta.rev + 1, updatedAt: now, backupAt: meta.backupAt, data: JSON.parse(json) });
                            blobs.forEach(([id, b]) => bs.put(b, id));
                            (del || []).forEach(id => bs.delete(id));
                        };
                    }).then(() => { meta.rev++; meta.updatedAt = now; savedJson = json; });
                });
                return chain;
            };
            let timer = 0;
            const flush = () => { clearTimeout(timer); return cur.value ? save().catch(fail('沒存到')) : Promise.resolve(); };
            watch(cur, () => { clearTimeout(timer); if (cur.value) timer = setTimeout(flush, 250); }, { deep: true });
            const needBackup = computed(() => meta.updatedAt > meta.backupAt);

            // ---------------- 案件 ----------------
            const refresh = async () => {
                cases.value = (await read('cases')).sort((a, b) => b.updatedAt - a.updatedAt)
                    .map(r => ({ id: r.id, name: r.data.name, n: C.stats(r.data.defects), dirty: r.updatedAt > r.backupAt && r.data.plans.length > 0 }));
            };
            const openCase = async (id) => {
                try {
                    const r = await read('cases', id), c = C.normalize(r.data);
                    Object.assign(meta, { rev: r.rev, updatedAt: r.updatedAt, backupAt: r.backupAt || 0 });
                    stale = false; savedJson = JSON.stringify(c);
                    Object.assign(f, { status: '', space: '', trade: '' }); outTrade.value = '';
                    cur.value = c; tab.value = 'plan'; curId.value = ''; planId.value = '';
                    if (c.plans.length) showPlan(c.plans[0].id);
                } catch (e) { fail('打不開這一案')(e); }
            };
            const leaveCase = async () => {
                closeDefect();
                await flush();
                cur.value = null; rep.value = null; dropUrls();
                await refresh().catch(fail('讀取失敗'));
            };
            const addCase = async () => {
                const name = newName.value.trim();
                if (!name) return;
                if (cases.value.some(c => c.name === name)) { notice.value = '已經有「' + name + '」了。'; return; }
                try {
                    const c = C.newCase(uid(), name);
                    await tx('readwrite', (cs) => cs.put({ id: c.id, rev: 1, updatedAt: Date.now(), backupAt: 0, data: c }));
                    newName.value = '';
                    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
                    await openCase(c.id);
                } catch (e) { fail('新增失敗')(e); }
            };
            const removeCase = async (c) => {
                if (!await ask('刪除「' + c.name + '」？圖面、照片和 ' + (c.n.open + c.n.fixed + c.n.ok) + ' 筆缺失都會從這台裝置刪掉，救不回來。' + (c.dirty && !TRIAL ? '\n這一案還有資料沒備份。' : ''), { ok: '刪除' })) return;
                try {
                    const r = await read('cases', c.id);
                    await tx('readwrite', (cs, bs) => { cs.delete(c.id); C.blobIds(r.data).forEach(id => bs.delete(id)); });
                    await refresh();
                } catch (e) { fail('刪除失敗')(e); }
            };

            // ---------------- 備份、讀回 ----------------
            const backup = async () => {
                await flush();
                busy.value = '整理備份…';
                try {
                    const c = JSON.parse(JSON.stringify(cur.value)), at = meta.updatedAt;
                    const parts = ['{"kind":"chuanhu-defects","v":1,"at":' + Date.now() + ',"data":' + JSON.stringify(c) + ',"blobs":{'];
                    let n = 0;
                    for (const id of C.blobIds(c)) {
                        const b = await read('blobs', id);
                        if (b) parts.push((n++ ? ',' : '') + JSON.stringify(id) + ':"' + await dataUrl(b) + '"');
                    }
                    parts.push('}}');
                    const a = document.createElement('a'), d = new Date();
                    a.href = URL.createObjectURL(new Blob(parts, { type: 'application/json' }));
                    a.download = P.safeName(c.name) + '_缺失備份_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + '.json';
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
                    meta.backupAt = at;
                    chain = chain.catch(() => {}).then(() => tx('readwrite', (cs) => { cs.get(c.id).onsuccess = (e) => { const r = e.target.result; if (r) cs.put({ ...r, backupAt: at }); }; }));
                    await chain;
                    notice.value = '備份檔已下載，請確認檔案有存到。用「讀回備份檔」可以在電腦或另一台手機接著用。';
                } catch (e) { return fail('備份失敗')(e); }
                busy.value = '';
            };
            const restore = async (b) => {
                if (!b || b.kind !== 'chuanhu-defects') throw new Error('這不是這個頁面的備份檔');
                const c = C.normalize(b.data), blobs = {}, old = await read('cases', c.id);
                C.blobIds(c).forEach(id => { if (b.blobs && b.blobs[id]) blobs[id] = fromDataUrl(b.blobs[id]); });
                if (c.plans.some(p => !blobs[p.id])) throw new Error('備份檔不完整，缺少圖面');
                if (old && !await ask('這台裝置已經有「' + old.data.name + '」。\n這台：' + old.data.defects.length + ' 筆，' + dateTime(old.updatedAt) + ' 改過\n備份檔：' + c.defects.length + ' 筆，' + dateTime(b.at) + ' 備份\n要用備份檔整個換掉這台的嗎？', { ok: '換掉' })) return;
                await tx('readwrite', (cs, bs) => {
                    if (old) C.blobIds(old.data).forEach(id => bs.delete(id));
                    Object.entries(blobs).forEach(([id, x]) => bs.put(x, id));
                    cs.put({ id: c.id, rev: (old ? old.rev : 0) + 1, updatedAt: b.at || Date.now(), backupAt: b.at || Date.now(), data: c });
                });
                dropUrls();
                await openCase(c.id);
            };
            const onRestore = async (e) => {
                const file = e.target.files[0];
                e.target.value = '';
                if (!file) return;
                try { busy.value = '讀取備份…'; const b = JSON.parse(await file.text()); busy.value = ''; await restore(b); } catch (x) { fail('讀不回來')(x instanceof SyntaxError ? new Error('檔案格式不對') : x); }
            };
            const loadSample = () => restore(JSON.parse(JSON.stringify(SAMPLE))).catch(fail('示範案載入失敗'));

            // ---------------- 圖面 ----------------
            const plan = computed(() => cur.value && cur.value.plans.find(p => p.id === planId.value));
            const pins = computed(() => cur.value.defects.filter(d => d.planId === planId.value));
            const addPlans = async (list) => {
                const put = {};
                list.forEach(x => { const id = uid(); put[id] = x.blob; urls[id] = URL.createObjectURL(x.blob); cur.value.plans.push({ id, name: x.name, w: x.w, h: x.h }); });
                await save(put);
                showPlan(Object.keys(put)[0]);
            };
            const onPlan = async (e) => {
                const file = e.target.files[0];
                e.target.value = '';
                if (!file) return;
                const stem = file.name.replace(/\.[^.]+$/, '').slice(0, 30) || '平面圖';
                let k = null;
                busy.value = '讀取圖面…';
                try {
                    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
                        const doc = await openPdf(file);
                        picker.value = { stem, pages: [], doc: Vue.markRaw(doc) };
                        k = doc;
                        for (let i = 1; i <= doc.numPages; i++) picker.value.pages.push({ no: i, on: doc.numPages === 1, thumb: '' });
                        if (doc.numPages === 1) { await importPages(); return; }
                        for (const x of picker.value.pages) {
                            busy.value = '讀取第 ' + x.no + '／' + doc.numPages + ' 頁';
                            const url = (await pageCanvas(doc, x.no, 420)).toDataURL('image/jpeg', 0.8);
                            if (!picker.value || picker.value.doc !== doc) break;
                            x.thumb = url;
                        }
                    } else await addPlans([{ ...await shrink(file, PLAN_EDGE, true), name: stem }]);
                    busy.value = '';
                } catch (x) {
                    if (k && !picker.value) { busy.value = ''; return; }   // 讀縮圖途中按了取消
                    closePicker(); fail('這個檔案打不開')(x);
                }
            };
            const closePicker = () => { if (picker.value) { picker.value.doc.destroy(); picker.value = null; } };
            const importPages = async () => {
                const k = picker.value, pages = k.pages.filter(p => p.on), out = [];
                try {
                    for (const p of pages) {
                        busy.value = '加入第 ' + p.no + ' 頁…';
                        const cv = await pageCanvas(k.doc, p.no, PLAN_EDGE);
                        out.push({ blob: await planBlob(cv), w: cv.width, h: cv.height, name: k.stem + (k.pages.length > 1 ? ' P' + p.no : '') });
                        cv.width = 0;
                    }
                    await addPlans(out);
                    busy.value = '';
                } catch (x) { fail('圖面加不進去')(x); }
                closePicker();
            };
            const renamePlan = async () => { const p = plan.value, n = await ask('圖面名稱', { input: true, value: p.name }); if (n) p.name = n; };
            const removePlan = async () => {
                const p = plan.value, n = pins.value.length;
                if (n) { notice.value = '這張圖上還有 ' + n + ' 筆缺失，要先刪掉那些才能刪圖。'; return; }
                if (!await ask('刪除圖面「' + p.name + '」？', { ok: '刪除' })) return;
                cur.value.plans = cur.value.plans.filter(x => x.id !== p.id);
                save(null, [p.id]).catch(fail('沒存到'));
                planId.value = '';
                if (cur.value.plans.length) showPlan(cur.value.plans[0].id);
            };

            // ---------------- 縮放、拖曳、點選 ----------------
            const size = () => ({ W: stage.value.clientWidth, H: stage.value.clientHeight });
            const fitted = () => { const { W, H } = size(); return C.fit(plan.value.w, plan.value.h, W, H); };
            const fitPlan = () => { if (stage.value && plan.value) Object.assign(view, fitted()); };
            const zoom = (k, x, y) => { const s = fitted().s; Object.assign(view, C.zoomAt(view, k, x, y, s * 0.8, Math.max(s * 10, 1))); };
            const zoomBy = (k) => { const { W, H } = size(); zoom(k, W / 2, H / 2); };
            const showPlan = (id) => { closeDefect(); planId.value = id; return nextTick(fitPlan); };
            const go = (t) => { closeDefect(); tab.value = t; window.scrollTo(0, 0); if (t === 'plan') nextTick(fitPlan); };
            // 把這筆移到看得到的地方；手機上編輯區會蓋住下面將近六成
            const reveal = (d, closeUp) => {
                const { W, H } = size(), phone = window.innerWidth <= 800, s = closeUp ? Math.max(view.s, fitted().s * 2.5) : view.s;
                const top = stage.value.getBoundingClientRect().top, free = phone ? Math.max(90, window.innerHeight * 0.42 - top) : H;
                const x = view.x + d.x * plan.value.w * view.s, y = view.y + d.y * plan.value.h * view.s;
                if (!closeUp && x > 30 && x < W - 70 && y > 30 && y < free - 30) return;
                Object.assign(view, { s, x: W / 2 - d.x * plan.value.w * s, y: free / 2 - d.y * plan.value.h * s });
            };
            const touches = new Map();
            let drag = null;
            const at = (e) => { const r = stage.value.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
            const down = (e) => {
                if (e.button) return;
                stage.value.setPointerCapture(e.pointerId);
                touches.set(e.pointerId, at(e));
                const pin = e.target.closest('.pin');
                drag = { moved: touches.size > 1, from: at(e), pin: pin && pin.dataset.id };
            };
            const move = (e) => {
                if (!touches.has(e.pointerId) || !drag) return;
                const a = touches.get(e.pointerId), b = at(e);
                if (touches.size === 1) {
                    if (!drag.moved && Math.hypot(b.x - drag.from.x, b.y - drag.from.y) < 8) return;
                    if (!drag.moved) { drag.moved = true; view.x += b.x - drag.from.x; view.y += b.y - drag.from.y; }
                    else { view.x += b.x - a.x; view.y += b.y - a.y; }
                } else if (touches.size === 2) {
                    const o = [...touches].find(([id]) => id !== e.pointerId)[1];
                    const was = Math.hypot(a.x - o.x, a.y - o.y), now = Math.hypot(b.x - o.x, b.y - o.y);
                    view.x += (b.x - a.x) / 2; view.y += (b.y - a.y) / 2;
                    if (was > 10) zoom(now / was, (b.x + o.x) / 2, (b.y + o.y) / 2);
                }
                touches.set(e.pointerId, b);
            };
            const cancel = (e) => { touches.delete(e.pointerId); if (drag) drag.moved = true; };
            const up = (e) => {
                if (!touches.delete(e.pointerId) || !drag) return;
                if (touches.size) { drag.moved = true; return; }
                const d = drag;
                drag = null;
                if (!d.moved) tap(d.from, d.pin);
            };
            const tap = (p, pin) => {
                const x = (p.x - view.x) / (plan.value.w * view.s), y = (p.y - view.y) / (plan.value.h * view.s);
                const inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
                if (moving.value) { if (inside) { def.value.x = x; def.value.y = y; moving.value = false; nextTick(() => reveal(def.value)); } return; }
                if (pin) { const d = cur.value.defects.find(q => q.id === pin); if (d) openDefect(d); return; }
                if (curId.value) { closeDefect(); return; }
                if (inside) openDefect(C.addDefect(cur.value, uid(), planId.value, x, y, Date.now()));
            };
            const wheel = (e) => { const p = at(e); zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y); };

            // ---------------- 一筆缺失 ----------------
            const def = computed(() => cur.value && cur.value.defects.find(d => d.id === curId.value));
            const openDefect = (d, closeUp) => {
                if (curId.value !== d.id) closeDefect();
                curId.value = d.id;
                nextTick(() => { if (panel.value) panel.value.scrollTop = 0; reveal(d, closeUp); });
            };
            const closeDefect = () => {
                const d = def.value;
                curId.value = ''; moving.value = false;
                if (d && C.isBlank(d)) C.removeDefect(cur.value, d.id);   // 誤點、什麼都沒填就不留
            };
            const locate = async (d) => { tab.value = 'plan'; await showPlan(d.planId); openDefect(d, true); };
            const startMove = () => { moving.value = true; };
            const mark = (s) => C.setStatus(def.value, s, Date.now());
            const removeDefect = async () => {
                const d = def.value;
                if (!C.isBlank(d) && !await ask('刪除缺失 ' + d.no + '？照片也會一起刪掉。', { ok: '刪除' })) return;
                curId.value = '';
                C.removeDefect(cur.value, d.id);
                save(null, d.photos.map(p => p.id)).catch(fail('沒存到'));
            };
            const photosOf = (d, kind) => d.photos.filter(p => p.kind === kind);
            const addPhotos = async (e, kind) => {
                const d = def.value, files = [...e.target.files];
                e.target.value = '';
                for (let i = 0; i < files.length; i++) {
                    busy.value = '存照片 ' + (i + 1) + '／' + files.length;
                    try {
                        const x = P.readExif(await files[i].arrayBuffer()), id = uid(), { blob } = await shrink(files[i], PHOTO_EDGE);
                        const t = x.date ? new Date(x.date + 'T' + (x.time || '00:00')).getTime() : files[i].lastModified;
                        urls[id] = URL.createObjectURL(blob);
                        d.photos.push({ id, kind, at: t || Date.now() });
                        try { await save({ [id]: blob }); } catch (err) { d.photos = d.photos.filter(p => p.id !== id); throw err; }
                    } catch (err) { fail('照片沒存到（' + files[i].name + '）')(err); return; }
                }
                busy.value = '';
            };
            const removePhoto = async () => {
                const { d, p } = big.value;
                if (!await ask('刪除這張照片？', { ok: '刪除' })) return;
                d.photos = d.photos.filter(x => x.id !== p.id);
                big.value = null;
                save(null, [p.id]).catch(fail('沒存到'));
            };

            // ---------------- 空間、篩選 ----------------
            const addSpace = async (pick) => {
                const d = def.value, n = await ask('空間名稱（例：更衣室）', { input: true });
                if (!n) return;
                if (!cur.value.spaces.some(s => s.name === n)) cur.value.spaces.push({ name: n, checkedAt: 0 });
                if (pick && d) d.space = n;
            };
            const spaceList = computed(() => C.spaceRows(cur.value));
            const toggleSpace = (r) => { const s = cur.value.spaces.find(x => x.name === r.name); s.checkedAt = s.checkedAt ? 0 : Date.now(); };
            const removeSpace = (r) => { cur.value.spaces = cur.value.spaces.filter(x => x.name !== r.name); };
            const used = (k) => C.groupBy(cur.value.defects, k, k === 'space' ? cur.value.spaces.map(s => s.name) : C.TRADES).map(g => g.name);
            const listed = computed(() => C.filterDefects(cur.value.defects, f).sort((a, b) => a.no - b.no));

            // ---------------- 出清單 ----------------
            const openReport = async (kind) => {
                const r = C.report(cur.value, { kind, trade: kind === 'trade' ? outTrade.value : '', withDone: kind === 'owner' && withDone.value });
                busy.value = '準備清單…';
                try {
                    await Promise.all(r.plans.map(p => loadUrl(p.id)).concat(...r.groups.map(g => g.items.map(d => Promise.all(d.photos.map(p => loadUrl(p.id)))))));
                    rep.value = r; busy.value = '';
                    window.scrollTo(0, 0);
                } catch (e) { fail('清單準備失敗')(e); }
            };
            // 位置小圖：框住缺失附近，寬度取整張圖的四分之一
            const cropStyle = (d) => {
                const p = cur.value.plans.find(x => x.id === d.planId), w = 34 * 4, h = w * p.h / p.w;
                return { width: w + 'mm', height: h + 'mm', left: (17 - d.x * w) + 'mm', top: (13 - d.y * h) + 'mm' };
            };
            const printPdf = async () => {
                await Promise.all([...document.querySelectorAll('.sheet img')].map(i => i.decode().catch(() => {})));
                const old = document.title;
                document.title = P.safeName(cur.value.name + '_' + rep.value.title + '_' + date(Date.now()).replace(/\//g, ''));
                window.print();
                document.title = old;
            };
            const copyWorker = async () => {
                const text = C.workerText(cur.value, outTrade.value);
                if (!text) { notice.value = '沒有待改善的項目。'; return; }
                try { await navigator.clipboard.writeText(text); notice.value = '已複製，可以貼到 LINE。'; }
                catch (e) { ask(text, { ok: '關閉', only: true }); }
            };

            // ---------------- 其他 ----------------
            const photoCases = (() => { try { return (JSON.parse(localStorage.getItem('chuanhu_site_photos_v1')).cases || []).map(c => c.name); } catch (e) { return []; } })();
            const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
            const onResize = () => { if (cur.value && tab.value === 'plan' && !rep.value && !curId.value) fitPlan(); };
            onMounted(() => {
                refresh().catch(fail('這個瀏覽器不能存資料（無痕模式？）'));
                document.addEventListener('visibilitychange', onHide);
                window.addEventListener('resize', onResize);
            });
            onBeforeUnmount(() => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('resize', onResize); });

            return { COMPANY, TRIAL, SAMPLE, STATUS: C.STATUS, TRADES: C.TRADES, NO_SPACE: C.NO_SPACE, NO_TRADE: C.NO_TRADE, statusLabel: C.statusLabel, statusAt: C.statusAt,
                date, dateTime, today: date(Date.now()), cases, cur, tab, planId, curId, newName, busy, notice, box, big, picker, rep, f, withDone, outTrade, view, moving, stage, panel,
                needBackup, photoCases, plan, pins, def, listed, spaceList, src, answer, openCase, leaveCase, addCase, removeCase, backup, onRestore, loadSample, go, showPlan, onPlan,
                closePicker, importPages, renamePlan, removePlan, fitPlan, zoomBy, down, move, up, cancel, wheel, openDefect, closeDefect, locate, startMove, mark, removeDefect, photosOf,
                addPhotos, removePhoto, addSpace, toggleSpace, removeSpace, used, openReport, cropStyle, printPdf, copyWorker };
        }
    }).mount('#app');
})();
