// 川互設計 - 工程帳務中心主程式
// 依賴：firebase-config.js、firebase compat、Vue 3
const { createApp, ref, computed, onMounted, watch } = Vue;

// ============================================================================
// Firebase 初始化（防止重複 init）
// ============================================================================
if (!firebase.apps.length) {
    firebase.initializeApp(window.FIREBASE_CONFIG);
}
const db = firebase.firestore();
const docRef = db.collection('appData').doc('engineering_tracker');

// ============================================================================
// Vue App
// ============================================================================
const app = createApp({
    setup() {
        // ====================================================================
        // 狀態（UI / 資料 / Modals）
        // ====================================================================
        const isLoading = ref(true);
        const isCloudSynced = ref(true);

        const currentViewMain = ref('project_view');
        const view = ref('list');
        const selectedProjectId = ref(null);
        const searchTerm = ref("");
        const searchTermContractor = ref("");
        const expandedItem = ref(null);
        const showFullContractorInfo = ref(false);

        const projects = ref([]);
        const items = ref({});
        const payments = ref({});
        const clientPayments = ref({});
        const contractors = ref([]);

        const projectModal = ref({ show: false, mode: 'add', name: "", clientTotal: "" });
        const itemModal = ref({ show: false, mode: 'add', id: null, name: "", total: "", categoryId: '', contractorId: '' });
        const confirmDelete = ref({ show: false, type: null, id: null, title: "", parentId: null });
        const contractorModal = ref({ show: false, mode: 'add', id: null, name: '', categoryId: '', phone: '', address: '', bankAccount: '', bankCode: '', bankName: '' });
        const clientPaymentModal = ref({ show: false, amount: "", date: new Date().toISOString().split('T')[0], note: "" });

        const newPayAmount = ref("");
        const newPayNote = ref("");
        const newPayDate = ref(new Date().toISOString().split('T')[0]);

        // ====================================================================
        // 工程類別（含顯示樣式）
        // ====================================================================
        const categories = [
            { id: 'cat1', name: '基礎拆除', color: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
            { id: 'cat2', name: '水電工程', color: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
            { id: 'cat3', name: '泥作工程', color: 'bg-orange-50 text-orange-700 border-orange-200' },
            { id: 'cat4', name: '木作工程', color: 'bg-amber-50 text-amber-700 border-amber-200' },
            { id: 'cat5', name: '油漆工程', color: 'bg-rose-50 text-rose-700 border-rose-200' },
            { id: 'cat6', name: '系統櫃體', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
            { id: 'cat7', name: '其他工程', color: 'bg-slate-100 text-slate-600 border-slate-200' }
        ];

        // 預設資料（雲端首次無資料時帶入）
        const defaultData = {
            projects: [
                { id: 'p1', name: '台北中山區-林宅翻修案', code: '2024-A01', status: '進行中', clientTotal: 500000 }
            ],
            contractors: [
                { id: 'con1', name: '王泥作 / 王大明', categoryId: 'cat1', phone: '0912-111111', address: '台北市...', bankAccount: '123-456-789001', bankCode: '004', bankName: '台灣銀行' }
            ],
            items: {
                'p1': [
                    { id: 'i1', name: '保護工程與清運', total: 85000, categoryId: 'cat1', contractorId: 'con1' }
                ]
            },
            payments: {
                'i1': [{ id: 'pay1', date: '2026-03-21', amount: 85000, note: '全額清償' }]
            },
            clientPayments: {
                'p1': [{ id: 'cp1', date: '2026-03-15', amount: 150000, note: '第一期開工訂金' }]
            }
        };

        // ====================================================================
        // 計算 helpers（計算金流）
        // ====================================================================
        const getClientPaidForProject = (pid) => {
            return (clientPayments.value[pid] || []).reduce((sum, p) => sum + p.amount, 0);
        };

        const getContractorPaidForProject = (pid) => {
            const its = items.value[pid] || [];
            let total = 0;
            its.forEach(it => {
                const pps = payments.value[it.id] || [];
                total += pps.reduce((sum, p) => sum + p.amount, 0);
            });
            return total;
        };

        // ====================================================================
        // Computed（搜尋過濾、現金流統計）
        // ====================================================================
        const filteredProjects = computed(() => {
            if (!searchTerm.value) return projects.value;
            const st = searchTerm.value.toLowerCase();
            return projects.value.filter(p => p.name.toLowerCase().includes(st) || p.code.toLowerCase().includes(st));
        });

        const enhancedFilteredProjects = computed(() => {
            return filteredProjects.value.map(p => ({
                ...p,
                cashFlow: getClientPaidForProject(p.id) - getContractorPaidForProject(p.id)
            }));
        });

        const currentProject = computed(() => {
            return projects.value.find(p => p.id === selectedProjectId.value) || { clientTotal: 0 };
        });

        const currentItems = computed(() => items.value[selectedProjectId.value] || []);
        const currentClientPayments = computed(() => clientPayments.value[selectedProjectId.value] || []);

        const clientStats = computed(() => {
            if (!selectedProjectId.value) return { totalPaid: 0, percent: 0 };
            const totalPaid = currentClientPayments.value.reduce((sum, p) => sum + p.amount, 0);
            const clientTotal = currentProject.value.clientTotal || 0;
            return {
                totalPaid,
                percent: clientTotal > 0 ? Math.min(100, Math.round((totalPaid / clientTotal) * 100)) : 0
            };
        });

        const projectStats = computed(() => {
            if (!selectedProjectId.value) return { totalQuote: 0, totalPaid: 0, percent: 0 };
            let totalQuote = 0;
            let totalPaid = 0;
            currentItems.value.forEach(it => {
                totalQuote += it.total;
                const pps = payments.value[it.id] || [];
                totalPaid += pps.reduce((sum, p) => sum + p.amount, 0);
            });
            return {
                totalQuote,
                totalPaid,
                percent: totalQuote > 0 ? Math.round((totalPaid / totalQuote) * 100) : 0
            };
        });

        const cashFlow = computed(() => clientStats.value.totalPaid - projectStats.value.totalPaid);

        const filteredContractors = computed(() => {
            if (!searchTermContractor.value) return contractors.value;
            const st = searchTermContractor.value.toLowerCase();
            return contractors.value.filter(c =>
                c.name.toLowerCase().includes(st) ||
                c.phone.includes(st) ||
                c.bankAccount.includes(st)
            );
        });

        const availableContractors = computed(() => {
            if (!itemModal.value.categoryId) return [];
            return contractors.value.filter(c => c.categoryId === itemModal.value.categoryId);
        });

        const isItemFormValid = computed(() =>
            itemModal.value.name && itemModal.value.total && itemModal.value.categoryId && itemModal.value.contractorId
        );

        const isContractorFormValid = computed(() =>
            contractorModal.value.name && contractorModal.value.categoryId &&
            contractorModal.value.phone && contractorModal.value.bankAccount && contractorModal.value.bankCode
        );

        // ====================================================================
        // 雲端資料載入 / 儲存
        // ====================================================================
        const loadData = async () => {
            isLoading.value = true;
            try {
                const doc = await docRef.get();
                if (doc.exists) {
                    const parsed = doc.data();
                    projects.value = parsed.projects || [];
                    items.value = parsed.items || {};
                    payments.value = parsed.payments || {};
                    clientPayments.value = parsed.clientPayments || {};
                    contractors.value = parsed.contractors || [];
                } else {
                    projects.value = defaultData.projects;
                    items.value = defaultData.items;
                    payments.value = defaultData.payments;
                    clientPayments.value = defaultData.clientPayments;
                    contractors.value = defaultData.contractors;
                }
            } catch (error) {
                console.error("讀取雲端資料失敗，改用 localStorage", error);
                const saved = localStorage.getItem('engineering_tracker_data_backup');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    projects.value = parsed.projects || [];
                    items.value = parsed.items || {};
                    payments.value = parsed.payments || {};
                    clientPayments.value = parsed.clientPayments || {};
                    contractors.value = parsed.contractors || [];
                }
            } finally {
                isLoading.value = false;
            }
        };

        let saveTimeout;
        const saveData = () => {
            if (isLoading.value) return;
            isCloudSynced.value = false;

            // 先寫 localStorage 作為備份
            localStorage.setItem('engineering_tracker_data_backup', JSON.stringify({
                projects: projects.value, items: items.value, payments: payments.value,
                clientPayments: clientPayments.value, contractors: contractors.value
            }));

            // debounce 1.5 秒後寫入雲端
            clearTimeout(saveTimeout);
            saveTimeout = setTimeout(async () => {
                try {
                    await docRef.set({
                        projects: projects.value,
                        items: items.value,
                        payments: payments.value,
                        clientPayments: clientPayments.value,
                        contractors: contractors.value
                    });
                    isCloudSynced.value = true;
                } catch (error) {
                    console.error("儲存至 Firebase 失敗:", error);
                }
            }, 1500);
        };

        // 監看所有資料變動，自動觸發儲存
        watch([projects, items, payments, clientPayments, contractors], saveData, { deep: true });

        // ====================================================================
        // 工具函式（顯示用）
        // ====================================================================
        const formatNum = (num) => Number(num || 0).toLocaleString();
        const getCategory = (id) => categories.find(c => c.id === id) || categories[categories.length - 1];
        const getContractorDetail = (id) => contractors.value.find(c => c.id === id) || {};
        const getContractorName = (id) => getContractorDetail(id).name || '未選擇工班';
        const getContractorBankAccount = (id) => getContractorDetail(id).bankAccount || '無帳號資訊';

        // ====================================================================
        // 專案管理
        // ====================================================================
        const openProject = (id) => {
            selectedProjectId.value = id;
            view.value = 'detail';
            expandedItem.value = null;
        };

        const openAddProjectModal = () => {
            projectModal.value = { show: true, mode: 'add', name: "", clientTotal: "" };
        };

        const openEditClientTotalModal = () => {
            projectModal.value = {
                show: true, mode: 'edit',
                name: currentProject.value.name,
                clientTotal: currentProject.value.clientTotal
            };
        };

        const saveProject = () => {
            if (projectModal.value.mode === 'add') {
                const id = 'p' + Date.now();
                projects.value.unshift({
                    id,
                    name: projectModal.value.name,
                    code: new Date().getFullYear() + '-N' + Math.floor(Math.random() * 900 + 100),
                    status: '進行中',
                    clientTotal: parseFloat(projectModal.value.clientTotal) || 0
                });
                items.value[id] = [];
                clientPayments.value[id] = [];
            } else {
                const p = projects.value.find(p => p.id === selectedProjectId.value);
                if (p) p.clientTotal = parseFloat(projectModal.value.clientTotal) || 0;
            }
            projectModal.value.show = false;
        };

        const toggleProjectStatus = () => {
            const p = currentProject.value;
            p.status = p.status === '進行中' ? '已完工' : '進行中';
        };

        // ====================================================================
        // 業主收款管理
        // ====================================================================
        const openClientPaymentModal = () => {
            clientPaymentModal.value = {
                show: true, amount: "",
                date: new Date().toISOString().split('T')[0],
                note: ""
            };
        };

        const submitClientPayment = () => {
            if (!clientPayments.value[selectedProjectId.value]) {
                clientPayments.value[selectedProjectId.value] = [];
            }
            clientPayments.value[selectedProjectId.value].push({
                id: 'cp' + Date.now(),
                date: clientPaymentModal.value.date,
                amount: parseFloat(clientPaymentModal.value.amount),
                note: clientPaymentModal.value.note
            });
            clientPaymentModal.value.show = false;
        };

        // ====================================================================
        // 發包工項管理
        // ====================================================================
        const openAddItem = (mode, categoryId = '', item = null) => {
            if (mode === 'add') {
                itemModal.value = { show: true, mode: 'add', id: null, name: "", total: "", categoryId: '', contractorId: '' };
            } else {
                itemModal.value = {
                    show: true, mode: 'edit',
                    id: item.id, name: item.name, total: item.total,
                    categoryId: item.categoryId, contractorId: item.contractorId
                };
            }
        };

        const selectCategoryForNewItem = (catId) => {
            itemModal.value.categoryId = catId;
            itemModal.value.contractorId = '';
        };

        const saveItem = () => {
            const m = itemModal.value;
            if (m.mode === 'add') {
                const id = 'i' + Date.now();
                if (!items.value[selectedProjectId.value]) {
                    items.value[selectedProjectId.value] = [];
                }
                items.value[selectedProjectId.value].push({
                    id, name: m.name, total: parseFloat(m.total),
                    categoryId: m.categoryId, contractorId: m.contractorId
                });
            } else {
                const it = items.value[selectedProjectId.value].find(i => i.id === m.id);
                if (it) {
                    it.name = m.name;
                    it.total = parseFloat(m.total);
                    it.categoryId = m.categoryId;
                    it.contractorId = m.contractorId;
                }
            }
            itemModal.value.show = false;
        };

        // ====================================================================
        // 工項展開 / 付款登錄
        // ====================================================================
        const toggleItemExpand = (id) => {
            if (expandedItem.value === id) {
                expandedItem.value = null;
                showFullContractorInfo.value = false;
            } else {
                expandedItem.value = id;
            }
            newPayAmount.value = "";
            newPayNote.value = "";
            newPayDate.value = new Date().toISOString().split('T')[0];
        };

        const submitPayment = (itemId) => {
            if (!newPayAmount.value || !newPayDate.value) return;
            if (!payments.value[itemId]) payments.value[itemId] = [];
            payments.value[itemId].push({
                id: 'pay' + Date.now(),
                date: newPayDate.value,
                amount: parseFloat(newPayAmount.value),
                note: newPayNote.value
            });
            newPayAmount.value = "";
            newPayNote.value = "";
            newPayDate.value = new Date().toISOString().split('T')[0];
        };

        // ====================================================================
        // 工項金額 / 比例計算
        // ====================================================================
        const getItemPaid = (item) => (payments.value[item.id] || []).reduce((sum, p) => sum + p.amount, 0);
        const getItemBalance = (item) => item.total - getItemPaid(item);
        const getItemPercent = (item) => {
            const paid = getItemPaid(item);
            return Math.min(100, Math.round((paid / item.total) * 100)) || 0;
        };
        const isOverpaid = (item) => getItemPaid(item) > item.total;

        // ====================================================================
        // 工班廠商管理
        // ====================================================================
        const openContractorModal = (mode, con = null) => {
            if (mode === 'add') {
                contractorModal.value = {
                    show: true, mode: 'add', id: null, name: '', categoryId: '',
                    phone: '', address: '', bankAccount: '', bankCode: '', bankName: ''
                };
            } else {
                contractorModal.value = {
                    show: true, mode: 'edit',
                    id: con.id, name: con.name, categoryId: con.categoryId,
                    phone: con.phone, address: con.address,
                    bankAccount: con.bankAccount, bankCode: con.bankCode, bankName: con.bankName
                };
            }
        };

        const saveContractor = () => {
            const cm = contractorModal.value;
            if (cm.mode === 'add') {
                contractors.value.push({
                    id: 'con' + Date.now(),
                    name: cm.name, categoryId: cm.categoryId,
                    phone: cm.phone, address: cm.address,
                    bankAccount: cm.bankAccount, bankCode: cm.bankCode, bankName: cm.bankName
                });
            } else {
                const con = contractors.value.find(c => c.id === cm.id);
                if (con) {
                    con.name = cm.name;
                    con.categoryId = cm.categoryId;
                    con.phone = cm.phone;
                    con.address = cm.address;
                    con.bankAccount = cm.bankAccount;
                    con.bankCode = cm.bankCode;
                    con.bankName = cm.bankName;
                }
            }
            contractorModal.value.show = false;
        };

        // ====================================================================
        // 通用刪除確認
        // ====================================================================
        const openDeleteModal = (type, id, title, parentId = null) => {
            confirmDelete.value = { show: true, type, id, title, parentId };
        };

        const executeDelete = () => {
            const { type, id, parentId } = confirmDelete.value;
            if (type === 'project') {
                projects.value = projects.value.filter(p => p.id !== id);
                delete items.value[id];
                delete clientPayments.value[id];
                if (selectedProjectId.value === id) {
                    view.value = 'list';
                    selectedProjectId.value = null;
                }
            } else if (type === 'item') {
                items.value[selectedProjectId.value] = items.value[selectedProjectId.value].filter(it => it.id !== id);
                delete payments.value[id];
            } else if (type === 'payment') {
                payments.value[parentId] = payments.value[parentId].filter(p => p.id !== id);
            } else if (type === 'clientPayment') {
                clientPayments.value[parentId] = clientPayments.value[parentId].filter(p => p.id !== id);
            } else if (type === 'contractor') {
                contractors.value = contractors.value.filter(c => c.id !== id);
            }
            confirmDelete.value.show = false;
        };

        // ====================================================================
        // 進入點：載入資料
        // ====================================================================
        onMounted(() => {
            loadData();

            document.addEventListener('keydown', (e) => {
                if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
                    e.preventDefault();
                    clearTimeout(saveTimeout);
                    isCloudSynced.value = false;
                    docRef.set({
                        projects: projects.value,
                        items: items.value,
                        payments: payments.value,
                        clientPayments: clientPayments.value,
                        contractors: contractors.value
                    }).then(() => {
                        isCloudSynced.value = true;
                    }).catch(err => console.error('Ctrl+S 立即儲存失敗:', err));
                }
            });
        });

        // ====================================================================
        // 暴露給模板使用
        // ====================================================================
        return {
            // 狀態
            isLoading, isCloudSynced, currentViewMain, view, selectedProjectId,
            searchTerm, searchTermContractor, expandedItem, showFullContractorInfo,
            // 資料
            projects, items, payments, clientPayments, contractors, categories,
            // Modals
            projectModal, itemModal, confirmDelete, contractorModal, clientPaymentModal,
            // 付款表單
            newPayAmount, newPayNote, newPayDate,
            // Computed
            filteredProjects, enhancedFilteredProjects, currentProject,
            currentItems, currentClientPayments, clientStats, projectStats, cashFlow,
            filteredContractors, availableContractors, isItemFormValid, isContractorFormValid,
            // 工具函式
            formatNum, getCategory, getContractorDetail, getContractorName, getContractorBankAccount,
            // 專案
            openProject, openAddProjectModal, openEditClientTotalModal, saveProject, toggleProjectStatus,
            // 收款
            openClientPaymentModal, submitClientPayment,
            // 工項
            openAddItem, selectCategoryForNewItem, saveItem,
            toggleItemExpand, submitPayment,
            getItemPaid, getItemBalance, getItemPercent, isOverpaid,
            // 工班
            openContractorModal, saveContractor,
            // 刪除
            openDeleteModal, executeDelete
        };
    }
});

app.mount('#app');
