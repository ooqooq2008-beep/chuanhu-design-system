// 川互設計 - 工地照片歸檔：純邏輯（不碰畫面、不連網路）
// 瀏覽器用 window.PhotoCore；測試用 require（node --test tests/*.test.js）
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.PhotoCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const pad = (n) => String(n).padStart(2, '0');
    const lines = (txt) => (txt || '').split('\n').map(x => x.trim()).filter(Boolean);

    // 日誌欄位與管理入口（assets/portal.js 的 LOG_FIELDS）同名，之後才接得起來
    const LOG_FIELDS = [
        { key: 'crew', label: '今日出工', hint: '一行一筆：工種／人數／廠商' },
        { key: 'done', label: '今日完成', hint: '一行一筆：（工種）項目，位置' },
        { key: 'doing', label: '進行中', hint: '一行一筆：（工種）項目，目前狀況' },
        { key: 'problems', label: '問題與處理', hint: '問題｜原因｜處理方式｜誰負責' },
        { key: 'materials', label: '材料進場', hint: '一行一筆' },
        { key: 'changes', label: '變更與業主交辦', hint: '一行一筆' },
        { key: 'plan', label: '明日預定', hint: '一行一筆' }
    ];

    // ---------------- EXIF：拍攝時間與 GPS ----------------
    // JPEG 讀 APP1；HEIC 等其他格式直接找 "Exif\0\0" 後面的 TIFF 區塊
    function findTiff(view) {
        const isTiff = (o) => o + 8 <= view.byteLength &&
            ((view.getUint32(o) === 0x49492A00) || (view.getUint32(o) === 0x4D4D002A));
        const isExif = (o) => o + 6 <= view.byteLength && view.getUint32(o) === 0x45786966 && view.getUint16(o + 4) === 0;
        if (view.byteLength > 4 && view.getUint16(0) === 0xFFD8) {
            let o = 2;
            while (o + 4 <= view.byteLength && view.getUint8(o) === 0xFF) {
                const marker = view.getUint8(o + 1);
                if (marker === 0xDA || marker === 0xD9) break;
                if (marker === 0xE1 && isExif(o + 4) && isTiff(o + 10)) return o + 10;
                o += 2 + view.getUint16(o + 2);
            }
            return -1;
        }
        for (let o = 0; o + 14 <= view.byteLength; o++) {
            if (view.getUint8(o) === 0x45 && isExif(o) && isTiff(o + 6)) return o + 6;
        }
        return -1;
    }

    function readExif(buffer) {
        const view = new DataView(buffer);
        const out = { date: '', time: '', gps: null };
        try {
            const t = findTiff(view);
            if (t < 0) return out;
            const le = view.getUint16(t) === 0x4949;
            const u16 = (o) => view.getUint16(o, le), u32 = (o) => view.getUint32(o, le);
            const ifd = (offset) => {
                const tags = {}, base = t + offset, n = u16(base);
                for (let i = 0; i < n; i++) {
                    const e = base + 2 + i * 12;
                    tags[u16(e)] = { type: u16(e + 2), count: u32(e + 4), at: e + 8 };
                }
                return tags;
            };
            const text = (tag) => {
                if (!tag) return '';
                const o = tag.count > 4 ? t + u32(tag.at) : tag.at;
                let s = '';
                for (let i = 0; i < tag.count; i++) { const c = view.getUint8(o + i); if (!c) break; s += String.fromCharCode(c); }
                return s;
            };
            const degrees = (tag, ref) => {
                if (!tag || tag.count < 3) return NaN;
                const o = t + u32(tag.at);
                const r = (i) => { const d = u32(o + i * 8 + 4); return d ? u32(o + i * 8) / d : (i ? 0 : NaN); };
                return (r(0) + r(1) / 60 + r(2) / 3600) * (/[SW]/.test(ref) ? -1 : 1);
            };
            const main = ifd(u32(t + 4));
            const exif = main[0x8769] ? ifd(u32(main[0x8769].at)) : {};
            const m = (text(exif[0x9003]) || text(exif[0x9004])).match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})/);
            if (m && +m[1] > 1990) { out.date = m[1] + '-' + m[2] + '-' + m[3]; out.time = m[4] + ':' + m[5]; }
            if (main[0x8825]) {
                const g = ifd(u32(main[0x8825].at));
                const lat = degrees(g[2], text(g[1])), lng = degrees(g[4], text(g[3]));
                if (isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) out.gps = { lat, lng };
            }
        } catch (e) { /* EXIF 壞掉就當作沒有，讓人自己填 */ }
        return out;
    }

    // ---------------- 用 GPS 認案子 ----------------
    function distance(a, b) {
        const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
        return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
    }
    // 回傳範圍內最近的案子；範圍內不只一案時 ambiguous = true，要請人確認
    function matchCase(gps, cases, radius) {
        if (!gps) return { caseId: '', ambiguous: false };
        const near = cases.filter(c => c.gps).map(c => ({ id: c.id, d: distance(gps, c.gps) }))
            .filter(x => x.d <= (radius || 150)).sort((a, b) => a.d - b.d);
        return { caseId: near.length ? near[0].id : '', ambiguous: near.length > 1 };
    }

    // ---------------- 分組、編號、檔名 ----------------
    // 依案件＋日期分組，組內照時間編號；沒有時間的排最後
    function groupPhotos(photos) {
        const map = new Map();
        photos.filter(p => p.caseId && p.date).forEach(p => {
            const key = p.caseId + '|' + p.date;
            if (!map.has(key)) map.set(key, { key, caseId: p.caseId, date: p.date, photos: [] });
            map.get(key).photos.push(p);
        });
        return [...map.values()]
            .sort((a, b) => b.date.localeCompare(a.date) || a.caseId.localeCompare(b.caseId))
            .map(g => ({ ...g, photos: g.photos.sort((a, b) => (a.time || '99').localeCompare(b.time || '99') || a.name.localeCompare(b.name)) }));
    }
    const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60);
    const ext = (name) => ((name || '').match(/\.([a-z0-9]{2,5})$/i) || [, 'jpg'])[1].toLowerCase();
    function baseName(p, no) {
        return [p.date.replace(/-/g, ''), p.time ? p.time.replace(':', '') : '時間未確認', pad(no), safeName(p.place), safeName(p.trade)].filter(Boolean).join('_');
    }
    const photoLine = (p, no) => '照片 ' + no + ' → ' + (p.place || '未確認位置') + '／' + (p.trade || '未確認工種') + '／' + (p.note || '無說明');

    // ---------------- 日誌文字 ----------------
    function logText(caseName, group, log) {
        const l = log || {};
        const out = ['【工程日誌】', '案名：' + caseName, '日期：' + group.date + '　　天氣：' + (l.weather || '未確認')];
        const section = (label, arr) => { out.push(label + '：' + (arr.length ? '' : '無')); arr.forEach(x => out.push('- ' + x)); };
        LOG_FIELDS.filter(f => f.key !== 'plan').forEach(f => section(f.label, lines(l[f.key])));
        section('照片對照', group.photos.map((p, i) => photoLine(p, i + 1)));
        section('明日預定', lines(l.plan));
        section('明日待辦', lines(l.todos));
        return out.join('\n');
    }
    function ownerDraft(log) {
        const l = log || {}, plain = (s) => s.replace(/^[（(][^）)]*[）)]\s*/, '');
        const out = ['您好，跟您回報今天的工程進度。'];
        const done = lines(l.done).map(plain), doing = lines(l.doing).map(plain), plan = lines(l.plan).map(plain);
        if (done.length) out.push('今天完成：' + done.join('、') + '。');
        if (doing.length) out.push('進行中：' + doing.join('、') + '。');
        if (plan.length) out.push('接下來：' + plan.join('、') + '。');
        return out.join('\n');
    }

    // ---------------- 給 Claude 的指令，和把回覆拆回各欄 ----------------
    const REPLY_FIELDS = LOG_FIELDS.concat([{ key: 'weather', label: '天氣' }, { key: 'todos', label: '明日待辦' }, { key: 'ownerReport', label: '業主回報稿' }]);
    function aiPrompt(caseName, group, raw) {
        return [
            '你是室內設計公司的工地祕書。請看我附上的工地照片和下面的 LINE 訊息，整理成工程日誌。',
            '規則：繁體中文、台灣工地用語；只寫照片和訊息裡看得到的事，看不出來就寫「未確認」，不要猜進度百分比；業主姓名、地址一律用案名代替。',
            '請完全照下面的標題輸出，每筆一行，沒有就留空，不要加其他說明：',
            '【照片】', '照片 1｜位置｜工種｜說明（每張照片一行，編號照檔名裡時間後面的兩碼）',
            '【天氣】', '【今日出工】', '工種／人數／廠商', '【今日完成】', '（工種）項目，位置', '【進行中】', '（工種）項目，目前狀況',
            '【問題與處理】', '問題｜原因｜處理方式｜誰負責', '【材料進場】', '【變更與業主交辦】', '【明日預定】',
            '【明日待辦】', '事項｜誰｜期限', '【業主回報稿】', '5–8 行，親切專業，不寫內部問題、責任歸屬、成本',
            '', '案名：' + caseName, '日期：' + group.date, '照片：共 ' + group.photos.length + ' 張',
            ...group.photos.map((p, i) => '照片 ' + (i + 1) + '｜' + (p.place || '') + '｜' + (p.trade || '') + '｜' + (p.note || '') + (p.time ? '（' + p.time + ' 拍）' : '')),
            '', 'LINE 訊息：', (raw || '').trim() || '（沒有）'
        ].join('\n');
    }
    function parseReply(text) {
        const out = { photos: {}, log: {} };
        let key = '';
        (text || '').split('\n').forEach(row => {
            const s = row.replace(/\*\*/g, '').replace(/^#+\s*/, '').trim();
            const h = s.match(/^【(.+?)】\s*(.*)$/);
            let body = s;
            if (h) {
                const f = REPLY_FIELDS.find(x => x.label === h[1]);
                key = h[1] === '照片' ? 'photos' : (f ? f.key : '');
                body = h[2];
                if (f) out.log[f.key] = '';
            }
            if (!key || !body) return;
            body = key === 'ownerReport' ? body : body.replace(/^[-・•]\s*/, '');
            if (key === 'photos') {
                const m = body.match(/^照片\s*(\d+)\s*[｜|](.*)$/);
                if (!m) return;
                const [place, trade, note] = m[2].split(/[｜|]/).map(x => { const v = (x || '').trim(); return v === '未確認' ? '' : v; });
                out.photos[+m[1]] = { place: place || '', trade: trade || '', note: note || '' };
            } else if (!/^(無|沒有)$/.test(body)) {
                out.log[key] += (out.log[key] ? '\n' : '') + body;
            }
        });
        return out;
    }

    function csv(caseName, group) {
        // 開頭是 = + - @ 的內容加單引號，避免 Excel 當成公式執行
        const q = (v) => '"' + String(v == null ? '' : v).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"';
        const rows = [['編號', '案名', '日期', '時間', '位置', '工種', '說明', '拍攝者', '給業主', '時間來源', '原始檔名']];
        group.photos.forEach((p, i) => rows.push([i + 1, caseName, p.date, p.time || '未確認', p.place, p.trade, p.note, p.by, p.forOwner ? '是' : '否', p.timeFrom, p.name]));
        return '\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n');
    }

    // ---------------- ZIP（只打包不壓縮，照片本來就壓過） ----------------
    const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
    const crc32 = (u8) => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
    // files: [{ path, data: Uint8Array }]，回傳可直接丟給 Blob 的片段陣列
    function zip(files) {
        const parts = [], central = [], enc = new TextEncoder(), now = new Date();
        const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
        const date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
        let offset = 0, cdSize = 0;
        files.forEach(f => {
            const name = enc.encode(f.path), crc = crc32(f.data), size = f.data.length;
            const common = (v, o) => {
                v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 4, 0, true);
                v.setUint16(o + 6, time, true); v.setUint16(o + 8, date, true); v.setUint32(o + 10, crc, true);
                v.setUint32(o + 14, size, true); v.setUint32(o + 18, size, true); v.setUint16(o + 22, name.length, true);
            };
            const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034B50, true); common(lh, 4);
            const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014B50, true); ch.setUint16(4, 20, true); common(ch, 6); ch.setUint32(42, offset, true);
            parts.push(new Uint8Array(lh.buffer), name, f.data);
            central.push(new Uint8Array(ch.buffer), name);
            offset += 30 + name.length + size; cdSize += 46 + name.length;
        });
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054B50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
        end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
        return parts.concat(central, new Uint8Array(end.buffer));
    }

    return { LOG_FIELDS, lines, readExif, distance, matchCase, groupPhotos, safeName, ext, baseName, photoLine, logText, ownerDraft, aiPrompt, parseReply, csv, zip };
});
