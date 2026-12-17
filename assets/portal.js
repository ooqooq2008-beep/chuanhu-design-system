// 川互設計 - 工作室管理入口（第一版）
// 依賴：firebase-config.js、auth.js（已登入）、firebase compat、Vue 3
// 功能：各案總覽、跨案待辦與逾期、議題時間軸、會議決議、檔案版本登記
// 案件清單直接讀「工程帳務中心」的案場（appData/engineering_tracker），不另外建立。
(function () {
    'use strict';
    const { createApp, ref, computed, onMounted } = Vue;

    if (!firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
    }
    const db = firebase.firestore();
    const FieldValue = firebase.firestore.FieldValue;
    const me = () => (firebase.auth().currentUser || {}).email || '';

    const PHASES = ['設計中', '報價中', '施工中', '驗收中', '已結案'];
    // 日期一律用本地時間的 YYYY-MM-DD（toISOString 是 UTC，台灣時間會差一天）
    const ymd = (x) => x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
    const today = () => ymd(new Date());
    const addDays = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return ymd(x); };
    const safeLink = (url) => /^https?:\/\//i.test(url || '') ? url : '';

    function listen(collection, target) {
        return db.collection(collection).onSnapshot(snap => {
            target.value = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        }, err => alert('讀取「' + collection + '」失敗：' + err.message));
    }

    createApp({
        setup() {
            const tab = ref('overview');
            const caseFilter = ref('');
            const loading = ref(true);

            const projects = ref([]);
            const caseMeta = ref([]);
            const tasks = ref([]);
            const issues = ref([]);
            const meetings = ref([]);
            const files = ref([]);

            onMounted(async () => {
                try {
                    const doc = await db.collection('appData').doc('engineering_tracker').get();
                    projects.value = (doc.exists && doc.data().projects) || [];
                } catch (e) {
                    alert('讀取案場清單失敗：' + e.message);
                }
                listen('portal_cases', caseMeta);
                listen('portal_tasks', tasks);
                listen('portal_issues', issues);
                listen('portal_meetings', meetings);
                listen('portal_files', files);
                loading.value = false;
            });

            const caseName = (id) => {
                if (!id) return '未指定案件';
                const p = projects.value.find(x => x.id === id);
                return p ? p.name : '（案場已刪除）';
            };
            const byCase = (arr) => caseFilter.value ? arr.filter(x => x.caseId === caseFilter.value) : arr;

            // ---------------- 各案總覽 ----------------
            const phaseOf = (id) => (caseMeta.value.find(m => m.id === id) || {}).phase || '';
            const setPhase = (id, phase) => db.collection('portal_cases').doc(id).set({ phase, updatedAt: FieldValue.serverTimestamp(), updatedBy: me() }, { merge: true });
            const isOverdue = (t) => !t.done && t.due && t.due < today();
            const overview = computed(() => projects.value
                .filter(p => p.status !== '已完工' || phaseOf(p.id) !== '已結案')
                .map(p => {
                    const ts = tasks.value.filter(t => t.caseId === p.id && !t.done);
                    const ms = meetings.value.filter(m => m.caseId === p.id).map(m => m.date).sort();
                    return {
                        ...p,
                        phase: phaseOf(p.id),
                        openTasks: ts.length,
                        overdue: ts.filter(isOverdue).length,
                        openIssues: issues.value.filter(i => i.caseId === p.id && i.status !== 'closed').length,
                        lastMeeting: ms.length ? ms[ms.length - 1] : ''
                    };
                })
                .sort((a, b) => b.overdue - a.overdue || b.openTasks - a.openTasks));
            const openCase = (id, to) => { caseFilter.value = id; tab.value = to || 'tasks'; window.scrollTo(0, 0); };

            // ---------------- 跨案待辦 ----------------
            const newTask = ref({ title: '', caseId: '', owner: '', due: '', source: '' });
            const showDone = ref(false);
            const addTask = async () => {
                const t = newTask.value;
                if (!t.title.trim()) return;
                await db.collection('portal_tasks').add({
                    title: t.title.trim(), caseId: t.caseId, owner: t.owner.trim(), due: t.due, source: t.source.trim(),
                    done: false, createdAt: FieldValue.serverTimestamp(), createdBy: me()
                });
                newTask.value = { title: '', caseId: t.caseId, owner: '', due: '', source: '' };
            };
            const toggleTask = (t) => db.collection('portal_tasks').doc(t.id).update({ done: !t.done, doneAt: !t.done ? today() : '', doneBy: me() });
            const removeTask = (t) => { if (confirm('刪除待辦「' + t.title + '」？')) db.collection('portal_tasks').doc(t.id).delete(); };
            const taskGroups = computed(() => {
                const list = byCase(tasks.value).filter(t => !t.done).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
                const d = today(), week = addDays(d, 7);
                return [
                    { key: 'overdue', label: '逾期', tone: 'text-red-600', items: list.filter(t => t.due && t.due < d) },
                    { key: 'today', label: '今天', tone: 'text-slate-900', items: list.filter(t => t.due === d) },
                    { key: 'week', label: '7 天內', tone: 'text-slate-900', items: list.filter(t => t.due > d && t.due <= week) },
                    { key: 'later', label: '之後', tone: 'text-slate-500', items: list.filter(t => t.due > week) },
                    { key: 'none', label: '未定期限', tone: 'text-slate-500', items: list.filter(t => !t.due) }
                ].filter(g => g.items.length);
            });
            const doneTasks = computed(() => byCase(tasks.value).filter(t => t.done).sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || '')).slice(0, 30));
            const overdueCount = computed(() => tasks.value.filter(isOverdue).length);

            // ---------------- 議題時間軸 ----------------
            const newIssue = ref({ title: '', caseId: '', text: '' });
            const openIssueId = ref('');
            const entryText = ref('');
            const addIssue = async () => {
                const i = newIssue.value;
                if (!i.title.trim()) return;
                const ref_ = await db.collection('portal_issues').add({
                    title: i.title.trim(), caseId: i.caseId, status: 'open',
                    entries: i.text.trim() ? [{ date: today(), text: i.text.trim(), by: me() }] : [],
                    createdAt: FieldValue.serverTimestamp(), createdBy: me()
                });
                newIssue.value = { title: '', caseId: i.caseId, text: '' };
                openIssueId.value = ref_.id;
            };
            // 時間軸只增不改：新增紀錄用 arrayUnion，不提供修改既有紀錄
            const addEntry = async (issue) => {
                if (!entryText.value.trim()) return;
                await db.collection('portal_issues').doc(issue.id).update({
                    entries: FieldValue.arrayUnion({ date: today(), text: entryText.value.trim(), by: me(), at: Date.now() })
                });
                entryText.value = '';
            };
            const setIssueStatus = (issue, status) => db.collection('portal_issues').doc(issue.id).update({
                status, entries: FieldValue.arrayUnion({ date: today(), text: status === 'closed' ? '【結案】' : '【重新開啟】', by: me(), at: Date.now() })
            });
            const issueList = computed(() => byCase(issues.value).slice().sort((a, b) => {
                if ((a.status === 'closed') !== (b.status === 'closed')) return a.status === 'closed' ? 1 : -1;
                const la = (a.entries || []).slice(-1)[0], lb = (b.entries || []).slice(-1)[0];
                return ((lb && lb.date) || '').localeCompare((la && la.date) || '');
            }));

            // ---------------- 會議決議 ----------------
            const newMeeting = ref({ date: today(), caseId: '', title: '', attendees: '', decisions: '' });
            const addMeeting = async () => {
                const m = newMeeting.value;
                const decisions = m.decisions.split('\n').map(s => s.trim()).filter(Boolean);
                if (!m.title.trim() && !decisions.length) return;
                await db.collection('portal_meetings').add({
                    date: m.date || today(), caseId: m.caseId, title: m.title.trim() || '會議', attendees: m.attendees.trim(),
                    decisions, createdAt: FieldValue.serverTimestamp(), createdBy: me()
                });
                newMeeting.value = { date: today(), caseId: m.caseId, title: '', attendees: '', decisions: '' };
            };
            const decisionToTask = async (m, text) => {
                await db.collection('portal_tasks').add({
                    title: text, caseId: m.caseId, owner: '', due: '', source: '會議 ' + m.date + '「' + m.title + '」',
                    done: false, createdAt: FieldValue.serverTimestamp(), createdBy: me()
                });
                alert('已加入待辦：' + text);
            };
            const meetingList = computed(() => byCase(meetings.value).slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')));

            // ---------------- 檔案版本登記 ----------------
            const newFile = ref({ name: '', caseId: '', ver: 'v1', note: '', link: '' });
            const verForm = ref({ fileId: '', ver: '', note: '', link: '' });
            const addFile = async () => {
                const f = newFile.value;
                if (!f.name.trim()) return;
                await db.collection('portal_files').add({
                    name: f.name.trim(), caseId: f.caseId,
                    versions: [{ ver: f.ver.trim() || 'v1', date: today(), note: f.note.trim(), link: safeLink(f.link.trim()), by: me(), at: Date.now() }],
                    createdAt: FieldValue.serverTimestamp(), createdBy: me()
                });
                newFile.value = { name: '', caseId: f.caseId, ver: 'v1', note: '', link: '' };
            };
            const startVersion = (f) => {
                const n = (f.versions || []).length + 1;
                verForm.value = { fileId: f.id, ver: 'v' + n, note: '', link: '' };
            };
            const addVersion = async (f) => {
                const v = verForm.value;
                await db.collection('portal_files').doc(f.id).update({
                    versions: FieldValue.arrayUnion({ ver: v.ver.trim() || ('v' + ((f.versions || []).length + 1)), date: today(), note: v.note.trim(), link: safeLink(v.link.trim()), by: me(), at: Date.now() })
                });
                verForm.value = { fileId: '', ver: '', note: '', link: '' };
            };
            const latest = (f) => (f.versions || []).slice(-1)[0] || {};
            const fileList = computed(() => byCase(files.value).slice().sort((a, b) => (latest(b).date || '').localeCompare(latest(a).date || '')));

            const tabs = [
                { key: 'overview', label: '總覽' },
                { key: 'tasks', label: '待辦' },
                { key: 'issues', label: '議題' },
                { key: 'meetings', label: '會議' },
                { key: 'files', label: '檔案' }
            ];

            return {
                tab, tabs, caseFilter, loading, projects, PHASES, today,
                caseName, phaseOf, setPhase, overview, openCase, isOverdue,
                newTask, addTask, toggleTask, removeTask, taskGroups, doneTasks, showDone, overdueCount,
                newIssue, addIssue, openIssueId, entryText, addEntry, setIssueStatus, issueList,
                newMeeting, addMeeting, decisionToTask, meetingList,
                newFile, verForm, addFile, startVersion, addVersion, latest, fileList, safeLink
            };
        }
    }).mount('#app');
})();
