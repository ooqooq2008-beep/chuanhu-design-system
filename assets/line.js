// 川互設計 - LINE 小幫手管理頁
// 依賴：firebase-config.js、auth.js（已登入）、firebase compat、Vue 3
// 讀寫：line_groups（群組↔案件）、portal_tasks（aiDraft 的交辦）、line_log_drafts → portal_logs
// 寫進 portal_logs／portal_tasks 的格式跟管理入口 portal.js 的「日誌」頁一樣。
(function () {
    'use strict';
    const { createApp, ref, computed, onMounted } = Vue;

    if (!firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
    }
    const db = firebase.firestore();
    const FieldValue = firebase.firestore.FieldValue;
    const me = () => (firebase.auth().currentUser || {}).email || '';

    // 跟 portal.js 一樣的日誌欄位
    const LOG_FIELDS = [
        { key: 'crew', label: '今日出工', hint: '一行一筆：工種／人數／廠商' },
        { key: 'done', label: '今日完成', hint: '一行一筆：（工種）項目，位置' },
        { key: 'doing', label: '進行中', hint: '一行一筆：（工種）項目，目前狀況' },
        { key: 'problems', label: '問題與處理', hint: '問題｜原因｜處理方式｜誰負責' },
        { key: 'materials', label: '材料進場', hint: '一行一筆' },
        { key: 'changes', label: '變更與業主交辦', hint: '一行一筆' },
        { key: 'photos', label: '照片對照', hint: '照片 → 位置／工種／說明' },
        { key: 'plan', label: '明日預定', hint: '一行一筆' }
    ];
    const lines = (txt) => (txt || '').split('\n').map(x => x.trim()).filter(Boolean);
    const YMD = /^\d{4}-\d{2}-\d{2}$/;
    const parseTodos = (txt) => lines(txt).map(l => {
        const [title, owner, due] = l.split(/[｜|]/).map(x => (x || '').trim());
        return { title, owner: owner || '', due: YMD.test(due || '') ? due : '', dueText: YMD.test(due || '') ? '' : (due || '') };
    }).filter(t => t.title);

    // 草稿（陣列）→ 表單（多行文字）
    const toForm = (draft) => {
        const d = draft || {};
        const f = { weather: d.weather || '', ownerReport: d.ownerReport || '' };
        LOG_FIELDS.forEach(x => { f[x.key] = (d[x.key] || []).join('\n'); });
        f.todos = (d.todos || []).map(t => [t.title, t.owner, t.due].join('｜')).join('\n');
        return f;
    };

    createApp({
        setup() {
            const tab = ref('tasks');
            const loading = ref(true);
            const projects = ref([]);
            const groups = ref([]);
            const draftTasks = ref([]);
            const drafts = ref([]);
            const digests = ref([]);

            onMounted(async () => {
                try {
                    const doc = await db.collection('appData').doc('engineering_tracker').get();
                    projects.value = (doc.exists && doc.data().projects) || [];
                } catch (e) {
                    alert('讀取案場清單失敗：' + e.message);
                }
                db.collection('line_groups').onSnapshot(s => {
                    groups.value = s.docs.map(d => ({ id: d.id, ...d.data() }))
                        .sort((a, b) => (a.caseId ? 1 : 0) - (b.caseId ? 1 : 0) || (a.name || '').localeCompare(b.name || ''));
                }, err => alert('讀取群組失敗：' + err.message));
                // 編輯中的欄位不要被即時更新蓋掉：只在第一次或筆數變動時重抓
                db.collection('portal_tasks').where('aiDraft', '==', true).onSnapshot(s => {
                    const keep = Object.fromEntries(draftTasks.value.map(t => [t.id, t]));
                    draftTasks.value = s.docs.map(d => keep[d.id] || { id: d.id, ...d.data() })
                        .sort((a, b) => ((b.createdAt && b.createdAt.seconds) || 0) - ((a.createdAt && a.createdAt.seconds) || 0));
                }, err => alert('讀取待辦失敗：' + err.message));
                db.collection('line_log_drafts').where('status', 'in', ['draft', 'failed']).onSnapshot(s => {
                    const keep = Object.fromEntries(drafts.value.map(d => [d.id, d]));
                    drafts.value = s.docs.map(d => {
                        if (keep[d.id]) return keep[d.id];
                        const x = { id: d.id, ...d.data() };
                        x.form = x.status === 'draft' ? toForm(x.draft) : null;
                        return x;
                    }).sort((a, b) => b.date.localeCompare(a.date));
                }, err => alert('讀取日誌草稿失敗：' + err.message));
                db.collection('line_group_digests').orderBy('date', 'desc').limit(7).onSnapshot(s => {
                    digests.value = s.docs.map(d => ({ id: d.id, ...d.data() }));
                }, err => alert('讀取群組重點失敗：' + err.message));
                loading.value = false;
            });

            const tabs = [
                { key: 'tasks', label: '待確認', count: () => draftTasks.value.length },
                { key: 'logs', label: '日誌草稿', count: () => drafts.value.length },
                { key: 'digest', label: '群組重點', count: () => 0 },
                { key: 'groups', label: '群組', count: () => groups.value.filter(g => !g.caseId && g.active !== false).length }
            ];

            const setGroupCase = (g, caseId) => db.collection('line_groups').doc(g.id).update({ caseId, updatedAt: FieldValue.serverTimestamp(), updatedBy: me() });

            const setGroupDigest = (g, on) => db.collection('line_groups').doc(g.id).update({ digest: on, updatedAt: FieldValue.serverTimestamp(), updatedBy: me() });

            const confirmTask = (t) => db.collection('portal_tasks').doc(t.id).update({
                title: (t.title || '').trim(), caseId: t.caseId || '', owner: (t.owner || '').trim(), due: t.due || '',
                aiDraft: false, confirmedAt: FieldValue.serverTimestamp(), confirmedBy: me()
            });
            const removeTask = (t) => { if (confirm('刪除「' + t.title + '」？')) db.collection('portal_tasks').doc(t.id).delete(); };

            const acceptDraft = async (d) => {
                if (!d.caseId) { alert('請先選案件'); return; }
                const f = d.form;
                const data = {
                    caseId: d.caseId, date: d.date, weather: (f.weather || '').trim(), raw: d.raw || '',
                    ownerReport: (f.ownerReport || '').trim(), todos: parseTodos(f.todos),
                    source: 'LINE 小幫手草稿', createdAt: FieldValue.serverTimestamp(),
                    updatedAt: FieldValue.serverTimestamp(), updatedBy: me()
                };
                LOG_FIELDS.forEach(x => { data[x.key] = lines(f[x.key]); });
                const batch = db.batch();
                const logRef = db.collection('portal_logs').doc();
                batch.set(logRef, data);
                data.todos.forEach(t => batch.set(db.collection('portal_tasks').doc(), {
                    title: t.title, caseId: d.caseId, owner: t.owner, due: t.due, source: '工地日誌 ' + d.date,
                    done: false, createdAt: FieldValue.serverTimestamp(), createdBy: me()
                }));
                batch.update(db.collection('line_log_drafts').doc(d.id), { status: 'accepted', caseId: d.caseId, logId: logRef.id, acceptedAt: FieldValue.serverTimestamp(), acceptedBy: me() });
                await batch.commit();
                alert('已存成正式日誌' + (data.todos.length ? '，' + data.todos.length + ' 筆待辦已加入跨案待辦' : ''));
            };
            const dismissDraft = (d) => { if (confirm('略過 ' + d.date + ' 這份草稿？')) db.collection('line_log_drafts').doc(d.id).update({ status: 'dismissed', dismissedBy: me() }); };

            const copyText = async (txt, what) => {
                try { await navigator.clipboard.writeText(txt || ''); alert('已複製' + (what || '')); }
                catch (e) { prompt('請手動複製：', txt || ''); }
            };

            return { tab, tabs, loading, projects, groups, draftTasks, drafts, digests, setGroupDigest, LOG_FIELDS, setGroupCase, confirmTask, removeTask, acceptDraft, dismissDraft, copyText };
        }
    }).mount('#app');
})();
