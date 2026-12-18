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
            const logs = ref([]);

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
                listen('portal_logs', logs);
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
            const editTaskId = ref('');
            const taskEdit = ref({ title: '', owner: '', due: '', caseId: '' });
            const startEditTask = (t) => { editTaskId.value = t.id; taskEdit.value = { title: t.title || '', owner: t.owner || '', due: t.due || '', caseId: t.caseId || '' }; };
            const saveTask = async (t) => {
                const e = taskEdit.value;
                if (!e.title.trim()) return;
                await db.collection('portal_tasks').doc(t.id).update({ title: e.title.trim(), owner: e.owner.trim(), due: e.due, caseId: e.caseId, updatedAt: FieldValue.serverTimestamp(), updatedBy: me() });
                editTaskId.value = '';
            };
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


            // ---------------- 工地日誌 ----------------
            // 格式照「現場監工系統」交接的三份產出：工程日誌／業主回報稿／明日待辦
            const LOG_FIELDS = [
                { key: 'crew', label: '今日出工', hint: '一行一筆：工種／人數／廠商' },
                { key: 'done', label: '今日完成', hint: '一行一筆：（工種）項目，位置' },
                { key: 'doing', label: '進行中', hint: '一行一筆：（工種）項目，目前狀況' },
                { key: 'problems', label: '問題與處理', hint: '問題｜原因｜處理方式｜誰負責' },
                { key: 'materials', label: '材料進場', hint: '一行一筆' },
                { key: 'changes', label: '變更與業主交辦', hint: '一行一筆' },
                { key: 'photos', label: '照片對照', hint: '照片 1 → 位置／工種／說明' },
                { key: 'plan', label: '明日預定', hint: '一行一筆' }
            ];
            const emptyLog = (caseId) => {
                const o = { caseId: caseId || '', date: today(), weather: '', raw: '', todos: '', ownerReport: '' };
                LOG_FIELDS.forEach(f => { o[f.key] = ''; });
                return o;
            };
            const logForm = ref(emptyLog());
            const editingLogId = ref('');
            const openLogId = ref('');
            const lines = (txt) => (txt || '').split('\n').map(x => x.trim()).filter(Boolean);
            const toDue = (txt, base) => {
                const b = base || today();
                const t = (txt || '').trim();
                let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
                if (m) return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
                m = t.match(/^(\d{1,2})[/.](\d{1,2})$/);
                if (m) return b.slice(0, 4) + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
                if (t === '明天') return addDays(b, 1);
                if (t === '後天') return addDays(b, 2);
                if (t === '今天') return b;
                return '';
            };
            // 明日待辦一行：事項｜誰｜期限（誰、期限可省略；「明天」以日誌日期起算）
            const parseTodos = (txt, base) => lines(txt).map(l => {
                const [title, owner, due] = l.split(/[｜|]/).map(x => (x || '').trim());
                return { title, owner: owner || '', due: toDue(due, base), dueText: due || '' };
            }).filter(t => t.title);

            // 同案未完成的待辦＝「延續」
            const carryOver = computed(() => logForm.value.caseId
                ? tasks.value.filter(t => t.caseId === logForm.value.caseId && !t.done).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'))
                : []);

            const logText = (l) => {
                const out = ['【工程日誌】', '案名：' + caseName(l.caseId), '日期：' + l.date + '　　天氣：' + (l.weather || '未確認')];
                LOG_FIELDS.forEach(f => {
                    const arr = Array.isArray(l[f.key]) ? l[f.key] : lines(l[f.key]);
                    out.push(f.label + '：' + (arr.length ? '' : '無'));
                    arr.forEach(x => out.push('- ' + x));
                });
                return out.join('\n');
            };
            const todoText = (l) => {
                const arr = Array.isArray(l.todos) ? l.todos : parseTodos(l.todos);
                if (!arr.length) return '【明日待辦】無';
                return ['【明日待辦】', '| 事項 | 誰 | 期限 |', '|---|---|---|']
                    .concat(arr.map(t => '| ' + t.title + ' | ' + (t.owner || '未定') + ' | ' + (t.due || t.dueText || '未定') + ' |')).join('\n');
            };
            // 業主回報稿草稿：今天完成 → 明天要做 → 需要業主確認（不放內部問題）
            const draftOwnerReport = () => {
                const l = logForm.value;
                const strip = (x) => x.replace(/^（[^）]*）/, '').trim();
                const done = lines(l.done).map(strip), plan = lines(l.plan).map(strip), ch = lines(l.changes);
                const out = ['您好，跟您回報今天的進度：'];
                out.push(done.length ? '今天完成：' + done.join('、') + '。' : '今天現場持續施工中。');
                if (lines(l.doing).length) out.push('進行中：' + lines(l.doing).map(strip).join('、') + '。');
                if (plan.length) out.push('明天預計：' + plan.join('、') + '。');
                if (ch.length) out.push('需要跟您確認：' + ch.join('；') + '。');
                const n = lines(l.photos).length;
                out.push(n ? '今天的照片另外附上 ' + n + ' 張。' : '今天的照片另外附上。');
                l.ownerReport = out.join('\n');
            };
            // 把當天 LINE 原文＋工地祕書指示一起複製，貼給 Claude 產出三份
            const AI_PROMPT = '你是川互 studio 的工地祕書。下面是今天 LINE 群組的訊息，請產出【一、工程日誌】【二、業主回報稿（LINE 用，5–8 行，不寫內部問題）】【三、明日待辦（事項｜誰｜期限，一行一筆）】三份，繁體中文、台灣工地用語。只寫訊息裡看得到的事，看不出來寫「未確認」，業主姓名地址用案名代替。最後一行列出可能漏回的訊息。';
            const copyText = async (txt, what) => {
                try { await navigator.clipboard.writeText(txt); alert('已複製' + (what || '')); }
                catch (e) { prompt('請手動複製：', txt); }
            };
            const copyAiPrompt = () => copyText(AI_PROMPT + '\n\n案名：' + caseName(logForm.value.caseId) + '　日期：' + logForm.value.date + '\n\n' + (logForm.value.raw || '（貼上 LINE 訊息）'), '給 Claude 的指令');

            const saveLog = async () => {
                const l = logForm.value;
                if (!l.caseId) { alert('請先選案件'); return; }
                const data = { caseId: l.caseId, date: l.date || today(), weather: l.weather.trim(), raw: l.raw, ownerReport: l.ownerReport.trim(), todos: parseTodos(l.todos, l.date || today()), updatedAt: FieldValue.serverTimestamp(), updatedBy: me() };
                LOG_FIELDS.forEach(f => { data[f.key] = lines(l[f.key]); });
                const isNew = !editingLogId.value;
                if (isNew && logs.value.some(x => x.caseId === l.caseId && x.date === data.date)
                    && !confirm(caseName(l.caseId) + ' ' + data.date + ' 已經有一份日誌，還要再存一份嗎？（要改舊的請按取消，到下面按「編輯」）')) return;
                if (isNew) {
                    data.createdAt = FieldValue.serverTimestamp();
                    await db.collection('portal_logs').add(data);
                } else {
                    await db.collection('portal_logs').doc(editingLogId.value).update(data);
                }
                // 新日誌的明日待辦自動加進跨案待辦（編輯舊日誌不重複加）
                if (isNew && data.todos.length) {
                    const batch = db.batch();
                    data.todos.forEach(t => batch.set(db.collection('portal_tasks').doc(), {
                        title: t.title, caseId: l.caseId, owner: t.owner, due: t.due, source: '工地日誌 ' + data.date,
                        done: false, createdAt: FieldValue.serverTimestamp(), createdBy: me()
                    }));
                    await batch.commit();
                }
                alert(isNew ? '日誌已儲存' + (data.todos.length ? '，' + data.todos.length + ' 筆待辦已加入跨案待辦' : '') : '日誌已更新');
                editingLogId.value = '';
                logForm.value = emptyLog(l.caseId);
            };
            const editLog = (l) => {
                const o = emptyLog(l.caseId);
                o.date = l.date; o.weather = l.weather || ''; o.raw = l.raw || ''; o.ownerReport = l.ownerReport || '';
                LOG_FIELDS.forEach(f => { o[f.key] = (l[f.key] || []).join('\n'); });
                o.todos = (l.todos || []).map(t => [t.title, t.owner, t.due || t.dueText].join('｜')).join('\n');
                logForm.value = o; editingLogId.value = l.id; window.scrollTo(0, 0);
            };
            const removeLog = (l) => {
                if (confirm('刪除 ' + l.date + ' ' + caseName(l.caseId) + ' 的日誌？（已加進待辦的項目不會一起刪）')) db.collection('portal_logs').doc(l.id).delete();
            };
            const cancelEditLog = () => { editingLogId.value = ''; logForm.value = emptyLog(logForm.value.caseId); };
            const logList = computed(() => byCase(logs.value).slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 60));


            // ---------------- 每日重點 ----------------
            // 一頁看完：選定日期各案日誌摘要、逾期與當天到期待辦、當天有新紀錄的議題、當天會議
            const digestDate = ref(today());
            const digest = computed(() => {
                const d = digestDate.value || today();
                const open = tasks.value.filter(t => !t.done);
                const dayLogs = logs.value.filter(l => l.date === d);
                const caseIds = new Set([
                    ...dayLogs.map(l => l.caseId),
                    ...open.filter(t => t.due && t.due <= d).map(t => t.caseId)
                ]);
                const cases = [...caseIds].map(id => {
                    const log = dayLogs.find(l => l.caseId === id);
                    return {
                        id, name: caseName(id), log,
                        overdue: open.filter(t => t.caseId === id && t.due && t.due < d),
                        dueToday: open.filter(t => t.caseId === id && t.due === d)
                    };
                }).sort((a, b) => b.overdue.length - a.overdue.length || a.name.localeCompare(b.name));
                return {
                    d, cases,
                    noLog: projects.value.filter(p => phaseOf(p.id) === '施工中' && !dayLogs.some(l => l.caseId === p.id)).map(p => p.name),
                    issues: issues.value.filter(i => (i.entries || []).some(e => e.date === d)),
                    meetings: meetings.value.filter(m => m.date === d),
                    overdueTotal: open.filter(t => t.due && t.due < d).length
                };
            });
            const digestText = () => {
                const g = digest.value, out = ['【每日重點】' + g.d];
                if (!g.cases.length) out.push('今天沒有日誌，也沒有到期待辦。');
                g.cases.forEach(c => {
                    out.push('', '■ ' + c.name);
                    if (c.log) {
                        if ((c.log.done || []).length) out.push('完成：' + c.log.done.join('、'));
                        if ((c.log.problems || []).length) out.push('問題：' + c.log.problems.join('；'));
                        if ((c.log.plan || []).length) out.push('明日：' + c.log.plan.join('、'));
                    } else out.push('今天沒填日誌');
                    c.overdue.forEach(t => out.push('逾期：' + t.title + '（' + (t.owner || '未指派') + '，' + t.due + '）'));
                    c.dueToday.forEach(t => out.push('今天到期：' + t.title + '（' + (t.owner || '未指派') + '）'));
                });
                if (g.noLog.length) out.push('', '施工中但沒日誌：' + g.noLog.join('、'));
                if (g.issues.length) out.push('', '議題有更新：' + g.issues.map(i => i.title).join('、'));
                if (g.meetings.length) out.push('', '會議：' + g.meetings.map(m => m.title).join('、'));
                return out.join('\n');
            };

            const tabs = [
                { key: 'overview', label: '總覽' },
                { key: 'logs', label: '日誌' },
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
                newFile, verForm, addFile, startVersion, addVersion, latest, fileList, safeLink,
                LOG_FIELDS, logForm, editingLogId, openLogId, carryOver, logText, todoText, draftOwnerReport,
                copyText, copyAiPrompt, saveLog, editLog, removeLog, cancelEditLog, logList,
                editTaskId, taskEdit, startEditTask, saveTask,
                digestDate, digest, digestText
            };
        }
    }).mount('#app');
})();
