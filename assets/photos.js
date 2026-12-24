// 川互設計 - 工地照片歸檔
// 依賴：Vue 3、config.js、photo-core.js
// 照片全程留在這台電腦：不登入、不連 Firebase、不上傳。案件清單和日誌文字存在瀏覽器 localStorage。
(function () {
    'use strict';
    const { createApp, ref, reactive, computed, watch, nextTick } = Vue;
    const C = window.PhotoCore;
    const COMPANY = window.APP_CONFIG.company.name;
    const STORE = 'chuanhu_site_photos_v1';
    const RADIUS = 150;           // 離工地幾公尺內算同一案
    const MARK_LONG_EDGE = 2560;  // 浮水印版長邊上限；原圖另外原封不動保存
    const FONT = '"Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif';

    const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } };

    async function drawPhoto(file, longEdge, paint) {
        const bmp = await createImageBitmap(file);
        const k = Math.min(1, longEdge / Math.max(bmp.width, bmp.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
        const g = cv.getContext('2d');
        g.drawImage(bmp, 0, 0, cv.width, cv.height);
        bmp.close();
        if (paint) paint(g, cv.width, cv.height);
        return new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('照片轉檔失敗')), 'image/jpeg', 0.9));
    }

    // 左下：時間（大）、案名・位置・工種；右下：公司名、拍攝者
    function paintMark(g, w, h, m) {
        const u = Math.min(w, h) / 100, padX = 3.5 * u, bar = 17 * u;
        const shade = g.createLinearGradient(0, h - bar * 1.5, 0, h);
        shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(0.45, 'rgba(0,0,0,.5)'); shade.addColorStop(1, 'rgba(0,0,0,.72)');
        g.fillStyle = shade; g.fillRect(0, h - bar * 1.5, w, bar * 1.5);
        g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
        const put = (text, size, weight, y, right, max) => {
            let s = size;
            do { g.font = weight + ' ' + s + 'px ' + FONT; s *= 0.94; } while (g.measureText(text).width > max && s > size * 0.45);
            g.textAlign = right ? 'right' : 'left';
            g.fillText(text, right ? w - padX : padX, y, max);
        };
        const inner = w - padX * 2;
        put(m.when, 6 * u, 700, h - 8.6 * u, false, inner * 0.64);
        put(m.what, 3.4 * u, 500, h - 3.6 * u, false, inner * 0.7);
        put(COMPANY, 4 * u, 700, h - 8.6 * u, true, inner * 0.32);
        if (m.by) put('拍攝：' + m.by, 3 * u, 400, h - 3.6 * u, true, inner * 0.27);
    }

    createApp({
        setup() {
            const saved = load();
            const cases = ref(saved.cases || []);
            const logs = reactive(saved.logs || {});
            const by = ref(saved.by || '');
            const photos = ref([]);
            const batchCase = ref('');
            const newCase = ref('');
            const busy = ref('');
            const notice = ref('');
            const reply = reactive({});
            const bulk = reactive({ caseId: '', date: '', place: '', trade: '' });
            const preview = ref(null);
            const useMark = ref(true);
            const dragging = ref(false);

            watch([cases, logs, by], () => {
                try { localStorage.setItem(STORE, JSON.stringify({ cases: cases.value, logs, by: by.value })); }
                catch (e) { notice.value = '日誌文字存不進瀏覽器，關掉前請先歸檔。'; }
            }, { deep: true });

            const caseName = (id) => (cases.value.find(c => c.id === id) || {}).name || '未指定案件';
            const groups = computed(() => C.groupPhotos(photos.value));
            const unsorted = computed(() => photos.value.filter(p => !p.caseId || !p.date));
            const picked = computed(() => photos.value.filter(p => p.picked));
            const canFolder = 'showDirectoryPicker' in window;
            const logOf = (g) => logs[g.key] || (logs[g.key] = { weather: '', raw: '', todos: '', ownerReport: '' });
            // 先建好每組的日誌，樣板才能直接 v-model
            watch(groups, gs => gs.forEach(logOf), { flush: 'sync' });

            // ---------------- 案件 ----------------
            const addCase = () => {
                const name = newCase.value.trim();
                if (!name) return;
                if (cases.value.some(c => C.safeName(c.name) === C.safeName(name))) { notice.value = '已經有「' + name + '」了。'; return; }
                cases.value.push({ id: uid(), name, gps: null });
                newCase.value = '';
            };
            const removeCase = (c) => {
                if (photos.value.some(p => p.caseId === c.id)) { notice.value = '還有照片歸在「' + c.name + '」，先改到別案再刪。'; return; }
                if (!confirm('從清單拿掉「' + c.name + '」？這案存在瀏覽器裡的日誌文字也會刪掉，已經歸檔的檔案不受影響。')) return;
                cases.value = cases.value.filter(x => x.id !== c.id);
                Object.keys(logs).filter(k => k.startsWith(c.id + '|')).forEach(k => delete logs[k]);
            };
            const autoMatch = (p) => {
                if (p.caseBy === 'manual') return;
                const m = C.matchCase(p.gps, cases.value, RADIUS);
                p.caseId = m.caseId; p.ambiguous = m.ambiguous; p.caseBy = m.caseId ? 'gps' : '';
                if (!p.caseId && !p.gps && batchCase.value) { p.caseId = batchCase.value; p.caseBy = 'batch'; }
            };
            const rematch = () => photos.value.forEach(autoMatch);
            watch(batchCase, rematch);
            // 手動指定過一次，就記住這個工地的位置，其他照片跟著認
            const assign = (p, caseId) => {
                p.caseId = caseId; p.caseBy = caseId ? 'manual' : ''; p.ambiguous = false;
                const c = cases.value.find(x => x.id === caseId);
                if (c && p.gps && !c.gps) {
                    c.gps = { ...p.gps };
                    notice.value = '已記住「' + c.name + '」的位置，之後在附近 ' + RADIUS + ' 公尺內拍的會自動歸到這案。';
                    rematch();
                }
            };
            const forgetPlace = (c) => { c.gps = null; rematch(); };

            // ---------------- 加照片 ----------------
            const addFiles = async (list) => {
                const files = [...list].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
                let dup = 0;
                for (let i = 0; i < files.length; i++) {
                    const f = files[i], sig = f.name + f.size + f.lastModified;
                    busy.value = '讀取照片 ' + (i + 1) + '／' + files.length;
                    if (photos.value.some(p => p.sig === sig)) { dup++; continue; }
                    const x = C.readExif(await f.arrayBuffer());
                    const p = reactive({
                        id: uid(), sig, name: f.name, file: Vue.markRaw(f), thumb: '', readable: true, picked: false,
                        date: x.date || ymd(new Date(f.lastModified)), time: x.time, timeFrom: x.time ? '相機' : '未確認',
                        gps: x.gps, caseId: '', caseBy: '', ambiguous: false,
                        place: '', trade: '', note: '', by: by.value, forOwner: true
                    });
                    try { p.thumb = URL.createObjectURL(await drawPhoto(f, 560)); }
                    catch (e) { p.readable = false; p.forOwner = false; }
                    autoMatch(p);
                    photos.value.push(p);
                }
                busy.value = '';
                if (dup) notice.value = dup + ' 張重複的照片沒有再加一次。';
            };
            const onPick = (e) => { addFiles(e.target.files).then(() => { e.target.value = ''; }); };
            const onDrop = (e) => { dragging.value = false; addFiles(e.dataTransfer.files); };
            const setTime = (p, t) => { p.time = t; p.timeFrom = t ? '手動' : '未確認'; };
            const removePhoto = (p) => { URL.revokeObjectURL(p.thumb); photos.value = photos.value.filter(x => x.id !== p.id); };
            const applyBulk = () => {
                picked.value.forEach(p => {
                    if (bulk.caseId) assign(p, bulk.caseId);
                    if (bulk.date) p.date = bulk.date;
                    if (bulk.place) p.place = bulk.place;
                    if (bulk.trade) p.trade = bulk.trade;
                });
                photos.value.forEach(p => { p.picked = false; });
                Object.assign(bulk, { caseId: '', date: '', place: '', trade: '' });
            };
            const pickGroup = (list) => { const on = list.some(p => !p.picked); list.forEach(p => { p.picked = on; }); };

            // ---------------- 日誌 ----------------
            const copyText = async (text, label) => {
                try { await navigator.clipboard.writeText(text); notice.value = '已複製' + label + '。'; }
                catch (e) { prompt('請手動複製' + label, text); }
            };
            const copyPrompt = (g) => copyText(C.aiPrompt(caseName(g.caseId), g, logOf(g).raw), '給 Claude 的指令，貼上時把浮水印版照片一起附上');
            const applyReply = (g) => {
                const r = C.parseReply(reply[g.key]);
                const nos = Object.keys(r.photos), keys = Object.keys(r.log).filter(k => r.log[k]);
                if (!nos.length && !keys.length) { notice.value = '認不出格式，請確認回覆裡有【今日完成】這類標題。'; return; }
                const log = logOf(g);
                if (keys.some(k => (log[k] || '').trim() && log[k] !== r.log[k]) && !confirm('日誌已經有內容，要用 Claude 的回覆蓋掉嗎？')) return;
                g.photos.forEach((p, i) => { const n = r.photos[i + 1]; if (n) ['place', 'trade', 'note'].forEach(k => { if (n[k]) p[k] = n[k]; }); });
                keys.forEach(k => { log[k] = r.log[k]; });
                reply[g.key] = '';
                notice.value = '已填入日誌，請看過一遍再給業主。';
            };
            const draftOwner = (g) => {
                const log = logOf(g);
                if ((log.ownerReport || '').trim() && !confirm('業主回報稿已經有內容，要重新產生嗎？')) return;
                log.ownerReport = C.ownerDraft(log);
            };

            // ---------------- 浮水印 ----------------
            const markInfo = (p) => ({
                when: p.date.replace(/-/g, '/') + (p.time ? ' ' + p.time : ''),
                what: [caseName(p.caseId), p.place, p.trade].filter(Boolean).join('・'), by: p.by
            });
            const marked = async (p, edge) => {
                const m = markInfo(p), all = m.when + m.what + m.by + COMPANY + '拍攝：';
                await Promise.all([400, 500, 700].map(w => document.fonts.load(w + ' 40px "Noto Sans TC"', all))).catch(() => {});
                return drawPhoto(p.file, edge, (g, w, h) => paintMark(g, w, h, m));
            };

            // ---------------- 歸檔 ----------------
            // 案名／日期／原圖、浮水印、工程日誌.txt、業主回報稿.txt、照片紀錄.csv
            const buildFiles = async (gs) => {
                const out = [], total = gs.reduce((n, g) => n + g.photos.length, 0);
                let n = 0;
                for (const g of gs) {
                    const name = caseName(g.caseId), dir = [C.safeName(name), g.date], log = logOf(g);
                    for (let i = 0; i < g.photos.length; i++) {
                        const p = g.photos[i], base = C.baseName(p, i + 1);
                        busy.value = '處理照片 ' + (++n) + '／' + total;
                        out.push({ dir: [...dir, '原圖'], name: base + '.' + C.ext(p.name), blob: p.file });
                        if (p.readable) out.push({ dir: [...dir, '浮水印'], name: base + '.jpg', blob: await marked(p, MARK_LONG_EDGE) });
                    }
                    const text = (file, body) => out.push({ dir, name: file, blob: new Blob([body], { type: 'text/plain' }) });
                    text('工程日誌.txt', C.logText(name, g, log).replace(/\n/g, '\r\n'));
                    if ((log.ownerReport || '').trim()) text('業主回報稿.txt', log.ownerReport.replace(/\r?\n/g, '\r\n'));
                    text('照片紀錄.csv', C.csv(name, g));
                }
                return out;
            };
            const sameBytes = async (a, b) => {
                if (a.size !== b.size) return false;
                const [x, y] = (await Promise.all([a.arrayBuffer(), b.arrayBuffer()])).map(v => new Uint8Array(v));
                return x.every((v, i) => v === y[i]);
            };
            // 這次開著頁面期間自己寫過、之後沒被動過的檔案，再歸檔時可以更新；其他檔案一律不動
            let lastRoot = null, written = new Map();
            const stamp = (f) => f.size + '|' + f.lastModified;
            const isOurs = (path, file) => written.has(path) && written.get(path) === stamp(file);
            // 改了位置、工種會換檔名：全部寫完後，把這次留下的舊檔名清掉，免得同一張存兩份
            const cleanOld = async (root, current) => {
                for (const path of [...written.keys()].filter(x => !current.has(x))) {
                    const names = path.split('/'), file = names.pop();
                    try {
                        let dir = root;
                        for (const d of names) dir = await dir.getDirectoryHandle(d);
                        if (isOurs(path, await (await dir.getFileHandle(file)).getFile())) await dir.removeEntry(file);
                    } catch (e) { if (e.name !== 'NotFoundError') throw e; }
                    written.delete(path);
                }
            };
            // 資料夾裡已有同名檔：內容一樣就略過，不一樣就另存 _2、_3，不蓋掉舊檔
            const writeSafe = async (root, f, current) => {
                let dir = root;
                for (const d of f.dir) dir = await dir.getDirectoryHandle(d, { create: true });
                const [, stem, suffix] = f.name.match(/^(.*)(\.[^.]+)$/);
                for (let i = 1; ; i++) {
                    const name = i === 1 ? f.name : stem + '_' + i + suffix, path = [...f.dir, name].join('/');
                    let old = null;
                    try { old = await (await dir.getFileHandle(name)).getFile(); }
                    catch (e) { if (e.name !== 'NotFoundError') throw e; }
                    if (old && await sameBytes(old, f.blob)) { current.add(path); return 'skipped'; }
                    const ours = old && isOurs(path, old);
                    if (old && !ours) continue;
                    const handle = await dir.getFileHandle(name, { create: true }), w = await handle.createWritable();
                    await w.write(f.blob); await w.close();
                    written.set(path, stamp(await handle.getFile()));
                    current.add(path);
                    return ours ? 'updated' : i === 1 ? 'new' : 'renamed';
                }
            };
            const warnUnsorted = () => !unsorted.value.length || confirm('還有 ' + unsorted.value.length + ' 張沒有案件或日期，這次不會歸檔。先歸其他的？');
            const saveFolder = async () => {
                if (!warnUnsorted()) return;
                let root;
                try { root = await window.showDirectoryPicker({ id: 'site-photos', mode: 'readwrite' }); } catch (e) { return; }
                try {
                    if (!lastRoot || !(await root.isSameEntry(lastRoot))) written = new Map();
                    lastRoot = root;
                    const count = { new: 0, updated: 0, skipped: 0, renamed: 0 }, current = new Set();
                    for (const f of await buildFiles(groups.value)) count[await writeSafe(root, f, current)]++;
                    await cleanOld(root, current);
                    photos.value.forEach(p => { if (p.caseId && p.date) p.saved = true; });
                    notice.value = '歸檔完成，存在「' + root.name + '」：新增 ' + (count.new + count.renamed) + ' 個檔案' +
                        (count.updated ? '，更新 ' + count.updated + ' 個' : '') + (count.skipped ? '，' + count.skipped + ' 個一樣的略過' : '') + (count.renamed ? '，其中 ' + count.renamed + ' 個同名檔另存成 _2' : '') + '。';
                } catch (e) { notice.value = '歸檔中斷：' + e.message + '。已寫入的檔案還在，可以再按一次。'; }
                busy.value = '';
            };
            const saveZip = async () => {
                if (!warnUnsorted()) return;
                try {
                    const files = [];
                    for (const f of await buildFiles(groups.value)) files.push({ path: [...f.dir, f.name].join('/'), data: new Uint8Array(await f.blob.arrayBuffer()) });
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(new Blob(C.zip(files), { type: 'application/zip' }));
                    a.download = '工地照片_' + ymd(new Date()) + '.zip';
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
                    photos.value.forEach(p => { if (p.caseId && p.date) p.saved = true; });
                    notice.value = '已打包下載 ZIP，解壓縮後就是依案件、日期分好的資料夾。';
                } catch (e) { notice.value = '打包失敗：' + e.message; }
                busy.value = '';
            };

            // ---------------- 業主 PDF ----------------
            const closePreview = () => { if (preview.value) preview.value.items.forEach(x => URL.revokeObjectURL(x.src)); preview.value = null; };
            const openPreview = async (g) => {
                closePreview();
                const list = g.photos.filter(p => p.forOwner && p.readable), items = [];
                try {
                    for (const p of list) {
                        busy.value = '準備 PDF ' + (items.length + 1) + '／' + list.length;
                        const blob = useMark.value ? await marked(p, 1400) : await drawPhoto(p.file, 1400);
                        items.push({ id: p.id, src: URL.createObjectURL(blob), time: p.time, title: [p.place, p.trade].filter(Boolean).join('・'), note: p.note });
                    }
                    preview.value = { g, name: caseName(g.caseId), date: g.date.replace(/-/g, '/'), report: logOf(g).ownerReport || '', items };
                } catch (e) { notice.value = 'PDF 準備失敗：' + e.message; }
                busy.value = '';
                window.scrollTo(0, 0);
            };
            const togglePreviewMark = () => openPreview(preview.value.g);
            const printPdf = async () => {
                await nextTick();
                await Promise.all([...document.querySelectorAll('.sheet img')].map(i => i.decode().catch(() => {})));
                const old = document.title;
                document.title = C.safeName(preview.value.name + '_工程進度_' + preview.value.g.date);
                window.print();
                document.title = old;
            };

            window.addEventListener('beforeunload', (e) => { if (photos.value.some(p => !p.saved)) { e.preventDefault(); e.returnValue = ''; } });

            return {
                COMPANY, RADIUS, LOG_FIELDS: C.LOG_FIELDS, cases, by, photos, batchCase, newCase, busy, notice, reply, bulk, preview, useMark, dragging,
                groups, unsorted, picked, canFolder, logs, caseName, addCase, removeCase, assign, forgetPlace, onPick, onDrop, setTime, removePhoto,
                applyBulk, pickGroup, copyText, copyPrompt, applyReply, draftOwner, saveFolder, saveZip, openPreview, closePreview, togglePreviewMark, printPdf,
                logText: (g) => C.logText(caseName(g.caseId), g, logs[g.key]),
                TRADES: ['保護', '拆除', '水電', '空調', '泥作', '木作', '系統櫃', '油漆', '鐵件', '石材', '玻璃', '木地板', '清潔', '其他'],
                PLACES: ['玄關', '客廳', '餐廳', '廚房', '主臥', '次臥', '書房', '浴室', '主浴', '客浴', '陽台', '全室']
            };
        }
    }).mount('#app');
})();
