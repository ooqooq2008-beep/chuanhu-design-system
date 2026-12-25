// 川互設計 - 報價工項整理
// 讀 projects 集合（報價單），依類別＋工項名稱彙整單位、次數、成本範圍，找出單位不一致或寫法不同的工項。
// 只讀報價單；標準寫法另存到 quote_items 集合，不回寫任何報價單。
(function () {
    'use strict';
    const { createApp, ref, computed, onMounted, reactive } = Vue;
    if (!firebase.apps.length) firebase.initializeApp(window.FIREBASE_CONFIG);
    const db = firebase.firestore();
    const categories = window.APP_CONFIG.categories;

    // 名稱正規化：去空白、全形英數轉半形、統一括號，讓「天花板 平釘」和「天花板平釘」算同一項
    const norm = (s) => String(s || '')
        .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
        .replace(/[\s\u3000]+/g, '').replace(/[（]/g, '(').replace(/[）]/g, ')').toLowerCase();
    const tally = (arr) => {
        const m = new Map();
        arr.forEach(v => m.set(v, (m.get(v) || 0) + 1));
        return [...m.entries()].map(([v, n]) => ({ v, n })).sort((a, b) => b.n - a.n);
    };
    const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : Math.round((s[h - 1] + s[h]) / 2); };
    const docId = (key) => key.replace(/[\/.#$\[\]]/g, '_').slice(0, 500);

    createApp({
        setup() {
            const loading = ref(true);
            const rows = ref([]);
            const projectCount = ref(0);
            const std = reactive({});
            const draft = reactive({});
            const catFilter = ref('');
            const q = ref('');
            const onlyIssues = ref(false);

            onMounted(async () => {
                try {
                    const snap = await db.collection('projects').get();
                    const out = [];
                    snap.forEach(doc => {
                        const p = doc.data();
                        projectCount.value++;
                        (p.items || []).forEach(it => {
                            if (!it.name || !String(it.name).trim()) return;
                            out.push({ cat: Number.isInteger(it.catIndex) ? it.catIndex : window.APP_CONFIG.otherCategoryIndex, name: String(it.name).trim(), unit: String(it.unit || '式').trim(), cost: Number(it.cost) || 0, project: p.projectName || '', date: p.docDate || '' });
                        });
                    });
                    rows.value = out;
                    const s = await db.collection('quote_items').get();
                    s.forEach(d => { std[d.data().key] = d.data(); });
                } catch (e) {
                    alert('讀取報價單失敗：' + e.message);
                }
                groups.value.forEach(g => { draft[g.key] = { name: (std[g.key] || {}).name || g.names[0].v, unit: (std[g.key] || {}).unit || g.units[0].v }; });
                loading.value = false;
            });

            const groups = computed(() => {
                const m = new Map();
                rows.value.forEach(r => {
                    const key = r.cat + '|' + norm(r.name);
                    if (!m.has(key)) m.set(key, { key, cat: r.cat, list: [] });
                    m.get(key).list.push(r);
                });
                return [...m.values()].map(g => {
                    const costs = g.list.map(r => r.cost).filter(c => c > 0);
                    const last = g.list.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
                    return {
                        key: g.key, cat: g.cat, count: g.list.length,
                        names: tally(g.list.map(r => r.name)), units: tally(g.list.map(r => r.unit)),
                        min: costs.length ? Math.min(...costs) : 0, max: costs.length ? Math.max(...costs) : 0, median: median(costs),
                        lastProject: last.project, lastDate: last.date
                    };
                }).sort((a, b) => a.cat - b.cat || b.count - a.count);
            });
            const needsCheck = (g) => g.units.length > 1 || g.names.length > 1;
            const issueCount = computed(() => groups.value.filter(needsCheck).length);
            const filtered = computed(() => groups.value.filter(g =>
                (catFilter.value === '' || String(g.cat) === catFilter.value) &&
                (!q.value || g.names.some(n => n.v.includes(q.value.trim()))) &&
                (!onlyIssues.value || needsCheck(g))));
            const sections = computed(() => categories.map((label, cat) => ({ cat, label, items: filtered.value.filter(g => g.cat === cat) })).filter(s => s.items.length));

            const saveStd = async (g) => {
                const d = draft[g.key];
                if (!d.name.trim()) return;
                const data = { key: g.key, cat: g.cat, category: categories[g.cat], name: d.name.trim(), unit: d.unit.trim() || '式', aliases: g.names.map(n => n.v), updatedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedBy: (firebase.auth().currentUser || {}).email || '' };
                await db.collection('quote_items').doc(docId(g.key)).set(data);
                std[g.key] = data;
            };

            const money = (n) => n ? n.toLocaleString() : '—';
            const exportCsv = () => {
                const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
                const head = ['類別', '標準工項', '標準單位', '已確認', '用過的寫法', '用過的單位', '次數', '成本最低', '成本中位', '成本最高', '最近案子', '最近日期'];
                const body = groups.value.map(g => {
                    const s = std[g.key];
                    return [categories[g.cat], s ? s.name : g.names[0].v, s ? s.unit : g.units[0].v, s ? '是' : '',
                        g.names.map(n => n.v).join('／'), g.units.map(u => u.v + '×' + u.n).join('／'), g.count, g.min, g.median, g.max, g.lastProject, g.lastDate];
                });
                const csv = '\uFEFF' + [head].concat(body).map(r => r.map(esc).join(',')).join('\r\n');
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
                a.download = '工項清單.csv';
                a.click();
            };

            return { loading, categories, groups, sections, catFilter, q, onlyIssues, issueCount, std, draft, saveStd, money, exportCsv, projectCount, rowCount: computed(() => rows.value.length) };
        }
    }).mount('#app');
})();
