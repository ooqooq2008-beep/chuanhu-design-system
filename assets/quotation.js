// 川互設計 - 報價系統主程式
// 依賴：firebase-config.js、config.js、firebase compat、xlsx、html2pdf.bundle
(function() {
    'use strict';

    const CONFIG = window.APP_CONFIG;
    const categories = CONFIG.categories;

    // ========================================================================
    // Firebase 初始化
    // ========================================================================
    if (!firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
    }
    const db = firebase.firestore();

    // 把資料放進 innerHTML 前先轉義，避免工項名稱裡的 < > 弄壞畫面
    function escapeHtml(v) {
        return String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    async function getCloudProjects() {
        const snapshot = await db.collection("projects").get();
        const projects = [];
        snapshot.forEach(doc => projects.push(doc.data()));
        return projects;
    }

    async function saveProjectToCloud(projectData) {
        await db.collection("projects").doc(projectData.id).set(projectData);
    }

    async function deleteProjectFromCloud(id) {
        await db.collection("projects").doc(id).delete();
    }

    // ========================================================================
    // 狀態與 DOM 引用
    // ========================================================================
    const state = {
        currentDocId: null,
        pastProjectsDB: [],
        stdItems: [],
        isInternalVisible: true,
        currentPasteTbody: null,
        isDirty: false
    };

    const container = document.getElementById('quotationContainer');
    const summaryTbody = document.querySelector('#summaryTable tbody');
    const loading = document.getElementById('loading-overlay');
    const loadingText = document.getElementById('loading-text');
    const pasteModal = document.getElementById('pasteModal');
    const pasteArea = document.getElementById('pasteArea');
    const importInput = document.getElementById('importFileInput');
    const importOldExcelInput = document.getElementById('importOldExcelInput');
    const toggleBtn = document.getElementById('toggleBtn');

    // ========================================================================
    // 自動儲存：localStorage 即時備份 + Firebase debounced 雲端同步
    // ========================================================================
    const DRAFT_KEY_PREFIX = 'quotation_draft_';
    const CLOUD_SAVE_DEBOUNCE_MS = 3000;
    let cloudSaveTimer = null;

    function getDraftKey(docId) {
        return DRAFT_KEY_PREFIX + (docId || 'new');
    }

    function saveDraftToLocalStorage() {
        try {
            const data = collectProjectData();
            data._draftSavedAt = Date.now();
            localStorage.setItem(getDraftKey(state.currentDocId), JSON.stringify(data));
        } catch (err) {
            console.error('localStorage 寫入失敗:', err);
        }
    }

    function loadDraftFromLocalStorage(docId) {
        try {
            const raw = localStorage.getItem(getDraftKey(docId));
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    }

    function clearDraftFromLocalStorage(docId) {
        localStorage.removeItem(getDraftKey(docId));
    }

    function setSaveStatus(status, customText) {
        const el = document.getElementById('autoSaveStatus');
        if (!el) return;
        el.className = 'auto-save-status ' + status;
        const labels = {
            saved: '✓ 已自動儲存',
            dirty: '⏳ 等待自動儲存...',
            saving: '☁️ 儲存中...',
            offline: '⚠ 離線，本機已備份',
            restored: '↩ 已還原未同步草稿'
        };
        el.textContent = customText || labels[status] || '';
    }

    function setDirty() {
        state.isDirty = true;
        setSaveStatus('dirty');
        // 立刻寫 localStorage（保證關瀏覽器不丟）
        saveDraftToLocalStorage();
        // debounce 3 秒後寫雲端
        scheduleCloudAutoSave();
    }

    function clearDirty() {
        state.isDirty = false;
        clearTimeout(cloudSaveTimer);
        setSaveStatus('saved');
    }

    function scheduleCloudAutoSave() {
        clearTimeout(cloudSaveTimer);
        cloudSaveTimer = setTimeout(autoSaveToCloud, CLOUD_SAVE_DEBOUNCE_MS);
    }

    async function autoSaveToCloud() {
        if (!state.isDirty) return;
        setSaveStatus('saving');
        try {
            const wasNewProject = !state.currentDocId;
            const data = collectProjectData();
            if (wasNewProject) {
                state.currentDocId = data.id;
                document.getElementById('currentDocIdDisplay').textContent = data.projectName || '未命名案場';
            }
            await saveProjectToCloud(data);
            // 清掉所有相關草稿（包含 'new' key，避免新案場第一次同步後殘留）
            if (wasNewProject) clearDraftFromLocalStorage(null);
            clearDraftFromLocalStorage(state.currentDocId);
            state.isDirty = false;
            setSaveStatus('saved');
        } catch (err) {
            console.error('自動雲端儲存失敗:', err);
            setSaveStatus('offline');
        }
    }

    window.addEventListener('beforeunload', (e) => {
        if (state.isDirty) {
            // 強制把最新狀態寫進 localStorage（同步、不靠 debounce）
            saveDraftToLocalStorage();
            e.preventDefault();
            e.returnValue = '';
        }
    });

    // ========================================================================
    // textarea 自動高度
    // ========================================================================
    document.addEventListener('input', (e) => {
        if (e.target.tagName.toLowerCase() === 'textarea') {
            e.target.style.height = 'auto';
            e.target.style.height = e.target.scrollHeight + 'px';
        }
    });

    function resizeAllTextareas() {
        document.querySelectorAll('textarea').forEach(el => {
            el.style.height = 'auto';
            el.style.height = el.scrollHeight + 'px';
        });
    }

    // ========================================================================
    // 表格列 HTML 產生器（取代原本三處重複）
    // ========================================================================
    function createItemRowHTML(item = {}) {
        const range = escapeHtml(item.range);
        const name = escapeHtml(item.name);
        const unit = escapeHtml(item.unit ?? '式');
        const qty = item.qty ?? 1;
        const amount = item.amount ?? 0;
        const remark = escapeHtml(item.remark);
        const cost = item.cost ?? 0;
        const margin = item.margin ?? CONFIG.defaults.defaultMargin;
        const isPlaceholder = !name;
        const internalCls = `internal-col ${state.isInternalVisible ? '' : 'hidden'}`;

        return `
            <td><input type="text" value="${range}"${isPlaceholder ? ' placeholder="範圍"' : ''}></td>
            <td class="autocomplete-container"><input type="text" class="item-name" value="${name}"${isPlaceholder ? ' placeholder="輸入關鍵字..."' : ''}></td>
            <td><input type="text" class="unit" value="${unit}"></td>
            <td><input type="number" class="qty" value="${qty}" min="0.1" step="0.1"></td>
            <td><span class="client-price readonly-num">0</span></td>
            <td><input type="number" class="client-amount" value="${amount}"></td>
            <td><textarea class="remark" rows="1"${isPlaceholder ? ' placeholder="備註"' : ''}>${remark}</textarea></td>
            <td class="${internalCls}"><input type="number" class="cost" value="${cost}"></td>
            <td class="${internalCls}"><input type="number" class="internal-qty" value="${qty}" min="0.1" step="0.1"></td>
            <td class="${internalCls}"><input type="number" class="margin" value="${margin}" step="0.01"></td>
            <td class="${internalCls}"><span class="cost-total-price cost-total-text">0</span></td>
            <td class="${internalCls}"><span class="margin-total-price margin-total-text">0</span></td>
            <td class="${internalCls}"><button class="btn-delete">刪除</button></td>
        `;
    }

    function appendItemRow(tbody, item = {}) {
        const newRow = document.createElement('tr');
        newRow.innerHTML = createItemRowHTML(item);
        tbody.appendChild(newRow);
        updateRowCalculations(newRow);
        return newRow;
    }

    // ========================================================================
    // 初始化類別表格
    // ========================================================================
    function initTables() {
        container.innerHTML = '';
        summaryTbody.innerHTML = '';
        categories.forEach((catName, index) => {
            const isCollapsed = index !== 0;
            const blockHTML = `
                <div class="category-block main-category" data-index="${index}">
                    <div class="category-header">
                        <h2 class="category-title">${catName}</h2>
                        <div class="header-controls">
                            <div class="bulk-margin-group ${state.isInternalVisible ? '' : 'hidden'}">
                                統一成數: <input type="number" class="bulk-margin-input" value="${CONFIG.defaults.defaultMargin}" step="0.01">
                                <button class="btn-bulk-margin">套用</button>
                            </div>
                            <span class="header-subtotal">小計：<span class="category-subtotal">0</span> 元</span>
                            <button class="btn-collapse">${isCollapsed ? '展開 ＋' : '收合 －'}</button>
                        </div>
                    </div>
                    <div class="category-content ${isCollapsed ? 'hidden' : ''}">
                        <div class="quote-table-scroll-wrapper">
                        <table class="quote-table">
                            <thead>
                                <tr>
                                    <th rowspan="2" width="5%">範圍</th>
                                    <th rowspan="2" width="16%">工程項目</th>
                                    <th rowspan="2" width="4%">單位</th>
                                    <th rowspan="2" width="4%">數量</th>
                                    <th rowspan="2" width="7%">單價</th>
                                    <th rowspan="2" width="9%">金額</th>
                                    <th rowspan="2" width="14%">備註說明</th>
                                    <th colspan="5" class="internal-col">成本</th>
                                    <th rowspan="2" class="internal-col" width="5%">操作</th>
                                </tr>
                                <tr class="internal-col">
                                    <th class="internal-th" width="6%">單價成本</th>
                                    <th class="internal-th" width="4%">數量</th>
                                    <th class="internal-th" width="4%">成數</th>
                                    <th class="internal-th" width="11%">成本總價</th>
                                    <th class="internal-th" width="11%">加成總和</th>
                                </tr>
                            </thead>
                            <tbody></tbody>
                        </table>
                        </div>
                        <div class="action-btns-row">
                            <button class="btn-add">＋ 新增細項</button>
                            <button class="btn-copy-last">⎘ 複製上一列</button>
                            <button class="btn-paste-excel">📋 從 Excel 貼上</button>
                        </div>
                    </div>
                </div>
            `;
            container.insertAdjacentHTML('beforeend', blockHTML);

            const sumRowHTML = `
                <tr id="sum-row-${index}">
                    <td>${index + 1}</td>
                    <td style="text-align: left; padding-left: 10px;">${catName}</td>
                    <td><span class="sum-client-amount readonly-num" style="color: var(--brand-main) !important; font-size: 16px;">0</span></td>
                    <td class="internal-col"><span class="sum-cost readonly-num">0</span></td>
                    <td class="internal-col"><span class="sum-profit readonly-num" style="color: #27ae60 !important;">0</span></td>
                    <td class="internal-col"><span class="sum-margin readonly-num">0.00</span></td>
                    <td><textarea class="sum-remark" rows="1" placeholder="輸入總表備註..."></textarea></td>
                </tr>
            `;
            summaryTbody.insertAdjacentHTML('beforeend', sumRowHTML);
        });
    }

    // ========================================================================
    // 計算邏輯
    // ========================================================================
    function updateRowCalculations(row) {
        const qty = parseFloat(row.querySelector('.qty').value) || 0;
        const cost = parseFloat(row.querySelector('.cost').value) || 0;
        const margin = parseFloat(row.querySelector('.margin').value) || 1;

        const internalCostTotal = Math.round(cost * qty);
        const marginTotal = internalCostTotal * margin;
        const clientAmount = marginTotal > 0 ? Math.ceil(marginTotal / 100) * 100 : 0;
        const clientPrice = qty > 0 ? Math.round(clientAmount / qty) : 0;

        row.querySelector('.client-price').textContent = clientPrice.toLocaleString();
        row.querySelector('.cost-total-price').textContent = internalCostTotal.toLocaleString();
        row.querySelector('.margin-total-price').textContent = marginTotal.toLocaleString();
        row.querySelector('.client-amount').value = clientAmount;
    }

    function calculateGrandTotals() {
        let projectAmtClient = 0;
        let projectAmtCost = 0;

        document.querySelectorAll('.main-category').forEach((block, index) => {
            let catClientTotal = 0;
            let catCostTotal = 0;
            block.querySelectorAll('tbody tr').forEach(row => {
                catClientTotal += (parseFloat(row.querySelector('.client-amount').value) || 0);
                catCostTotal += (parseFloat(row.querySelector('.cost-total-price').textContent.replace(/,/g, '')) || 0);
            });
            block.querySelector('.category-subtotal').textContent = catClientTotal.toLocaleString();
            projectAmtClient += catClientTotal;
            projectAmtCost += catCostTotal;

            const catProfit = catClientTotal - catCostTotal;
            const catMargin = catCostTotal > 0 ? (catClientTotal / catCostTotal).toFixed(2) : "-";

            const sumRow = document.getElementById(`sum-row-${index}`);
            sumRow.querySelector('.sum-client-amount').textContent = catClientTotal.toLocaleString();
            sumRow.querySelector('.sum-cost').textContent = catCostTotal.toLocaleString();
            sumRow.querySelector('.sum-profit').textContent = catProfit.toLocaleString();
            sumRow.querySelector('.sum-margin').textContent = catMargin;
        });

        document.getElementById('sumProjectAmtClient').textContent = projectAmtClient.toLocaleString();
        document.getElementById('sumProjectAmtCost').textContent = projectAmtCost.toLocaleString();
        document.getElementById('sumProjectAmtProfit').textContent = (projectAmtClient - projectAmtCost).toLocaleString();
        document.getElementById('sumProjectAmtMargin').textContent = projectAmtCost > 0 ? (projectAmtClient / projectAmtCost).toFixed(2) : "-";

        const mgmtFeePct = parseFloat(document.getElementById('managementFeePct').value) || 0;
        const mgmtFeeClient = Math.round(projectAmtClient * (mgmtFeePct / 100));
        const mgmtFeeCost = 0;
        const mgmtFeeProfit = mgmtFeeClient - mgmtFeeCost;

        document.getElementById('sumMgmtFeeClient').textContent = mgmtFeeClient.toLocaleString();
        document.getElementById('sumMgmtFeeCost').textContent = mgmtFeeCost.toLocaleString();
        document.getElementById('sumMgmtFeeProfit').textContent = mgmtFeeProfit.toLocaleString();

        const subtotalClient = projectAmtClient + mgmtFeeClient;
        const subtotalCost = projectAmtCost + mgmtFeeCost;
        const subtotalProfit = subtotalClient - subtotalCost;

        document.getElementById('sumSubtotalClient').textContent = subtotalClient.toLocaleString();
        document.getElementById('sumSubtotalCost').textContent = subtotalCost.toLocaleString();
        document.getElementById('sumSubtotalProfit').textContent = subtotalProfit.toLocaleString();
        document.getElementById('sumSubtotalMargin').textContent = subtotalCost > 0 ? (subtotalClient / subtotalCost).toFixed(2) : "-";

        const taxPct = parseFloat(document.getElementById('taxPct').value) || 0;
        const taxClient = Math.round(subtotalClient * (taxPct / 100));
        const taxCost = taxClient;
        const taxProfit = 0;

        document.getElementById('sumTaxClient').textContent = taxClient.toLocaleString();
        document.getElementById('sumTaxCost').textContent = taxCost.toLocaleString();
        document.getElementById('sumTaxProfit').textContent = taxProfit.toLocaleString();

        const finalTotalClient = subtotalClient + taxClient;
        const finalTotalCost = subtotalCost + taxCost;
        const finalTotalProfit = finalTotalClient - finalTotalCost;

        document.getElementById('sumFinalTotalClient').textContent = finalTotalClient.toLocaleString();
        document.getElementById('sumFinalTotalCost').textContent = finalTotalCost.toLocaleString();
        document.getElementById('sumFinalTotalProfit').textContent = finalTotalProfit.toLocaleString();
        document.getElementById('sumFinalTotalMargin').textContent = finalTotalCost > 0 ? (finalTotalClient / finalTotalCost).toFixed(2) : "-";

        document.getElementById('grandTotalText').textContent = finalTotalClient.toLocaleString();
        document.getElementById('summaryGrandTotalText').textContent = finalTotalClient.toLocaleString();
    }

    // ========================================================================
    // 雲端列表載入與渲染
    // ========================================================================
    async function fetchProjectsFromCloud() {
        const grid = document.getElementById('projectGrid');
        grid.innerHTML = '<p style="color: #7f8c8d; font-weight: bold;">正在連線雲端資料庫，請稍候...</p>';
        state.pastProjectsDB = [];

        try {
            const projects = await getCloudProjects();
            grid.innerHTML = '';

            if (projects.length === 0) {
                grid.innerHTML = '<p style="color: #7f8c8d;">目前雲端還沒有案場，點擊上方「＋ 新增案場」或「📂 匯入舊版 Excel」開始吧！</p>';
                return;
            }

            projects.forEach((data) => {
                const card = document.createElement('div');
                card.className = 'project-card';
                card.innerHTML = `
                    <h3>📁 ${data.projectName || '未命名案場'}</h3>
                    <p>客戶：${data.clientName || '未填寫'}</p>
                    <p>日期：${data.docDate || '無'}</p>
                    <p style="font-weight:bold; color:var(--brand-main);">總額：NT$ ${Number(data.grandTotal).toLocaleString()}</p>
                    <button class="del-project-btn" data-id="${data.id}">刪除</button>
                `;
                card.addEventListener('click', (e) => {
                    if (e.target.classList.contains('del-project-btn')) return;
                    loadProjectToEditor(data.id, data);
                });

                card.querySelector('.del-project-btn').addEventListener('click', async () => {
                    if (confirm('確定要從雲端刪除這個案場嗎？此動作無法復原！')) {
                        loading.style.display = 'flex';
                        loadingText.innerText = '正在刪除雲端資料...';
                        await deleteProjectFromCloud(data.id);
                        clearDraftFromLocalStorage(data.id);
                        await fetchProjectsFromCloud();
                        loading.style.display = 'none';
                    }
                });
                grid.appendChild(card);

                if (data.items && data.items.length > 0) {
                    data.items.forEach(item => {
                        if (item.name) {
                            state.pastProjectsDB.push({
                                name: data.projectName, date: data.docDate,
                                item: item.name, unit: item.unit,
                                cost: item.cost, margin: item.margin, remark: item.remark
                            });
                        }
                    });
                }
            });
            // 工項標準清單（報價工項整理頁存的），自動完成時優先列出；讀不到不影響報價
            try {
                const stdSnap = await db.collection('quote_items').get();
                state.stdItems = [];
                stdSnap.forEach(doc => state.stdItems.push(doc.data()));
            } catch (e) {
                console.warn('讀取工項標準清單失敗：', e);
            }
        } catch (error) {
            console.error("載入資料失敗:", error);
            grid.innerHTML = '<p style="color: red;">載入資料失敗，請確認您的網路連線或 Firebase 權限設定。</p>';
        }
    }

    // ========================================================================
    // 載入案場到編輯器
    // ========================================================================
    function loadProjectToEditor(docId, data) {
        clearDirty();
        state.currentDocId = docId;

        // 檢查 localStorage 是否有未同步草稿，有的話自動還原（草稿存在 = 雲端是舊版）
        const draft = loadDraftFromLocalStorage(docId);
        if (draft) {
            const minutesAgo = Math.floor((Date.now() - (draft._draftSavedAt || 0)) / 60000);
            console.log(`偵測到 ${minutesAgo} 分鐘前的未同步草稿，自動還原`);
            data = draft;
            // 還原成功後讓用戶看到「已還原」狀態 1.5 秒，再切回「已儲存」
            setTimeout(() => setSaveStatus('restored'), 0);
            setTimeout(() => setSaveStatus('saved'), 2500);
        }

        document.getElementById('currentDocIdDisplay').textContent = data.projectName || '未命名案場';

        document.getElementById('docDate').value = data.docDate || '';
        document.getElementById('clientName').value = data.clientName || '';
        document.getElementById('clientPhone').value = data.clientPhone || '';
        document.getElementById('projectName').value = data.projectName || '';
        document.getElementById('designerName').value = data.designerName || CONFIG.designer.name;
        document.getElementById('designerPhone').value = data.designerPhone || CONFIG.designer.phone;
        document.getElementById('companyPhone').value = data.companyPhone || CONFIG.company.phone;
        document.getElementById('companyId').value = data.companyId || CONFIG.company.taxId;
        document.getElementById('projectAddress').value = data.projectAddress || '';
        document.getElementById('companyAddress').value = data.companyAddress || CONFIG.company.address;

        document.getElementById('managementFeePct').value = data.mgmtFeePct || CONFIG.defaults.managementFeePercent;
        document.getElementById('mgmtFeeRemark').value = data.mgmtFeeRemark || '';
        document.getElementById('taxPct').value = data.taxPct || CONFIG.defaults.taxPercent;
        document.getElementById('taxRemark').value = data.taxRemark || '';

        initTables();

        if (data.summaryRemarks) {
            data.summaryRemarks.forEach(rem => {
                const row = document.getElementById(`sum-row-${rem.index}`);
                if (row) row.querySelector('.sum-remark').value = rem.text;
            });
        }

        if (data.items) {
            data.items.forEach(item => {
                const block = document.querySelector(`.main-category[data-index="${item.catIndex}"]`);
                if (block) {
                    appendItemRow(block.querySelector('tbody'), item);
                }
            });
        }

        document.getElementById('page-dashboard').classList.remove('active');
        document.getElementById('page-quotation').classList.add('active');

        document.querySelectorAll('.internal-col, .bulk-margin-group').forEach(el => {
            if (state.isInternalVisible) el.classList.remove('hidden');
            else el.classList.add('hidden');
        });
        calculateGrandTotals();

        setTimeout(resizeAllTextareas, 100);
    }

    // ========================================================================
    // Excel 匯入舊報價單（學習資料）
    // ========================================================================
    document.getElementById('btnImportOldExcel').addEventListener('click', () => importOldExcelInput.click());

    importOldExcelInput.addEventListener('change', async (e) => {
        const files = e.target.files;
        if (!files || files.length === 0) return;

        loading.style.display = 'flex';
        loadingText.innerText = '正在解析 Excel 資料並上傳至雲端庫...';

        let addedCount = 0;
        for (const file of files) {
            try {
                const dataArray = await readExcelFile(file);
                const newProject = parseOldExcelToProject(dataArray, file.name);
                if (newProject.items.length > 0) {
                    await saveProjectToCloud(newProject);
                    addedCount++;
                }
            } catch (err) {
                console.error("解析或上傳失敗: " + file.name, err);
            }
        }

        if (addedCount > 0) {
            await fetchProjectsFromCloud();
            alert(`✅ 成功匯入並上傳 ${addedCount} 份報價單至雲端！\n系統已自動將裡面的價格與細項加入 AI 記憶庫中。`);
        } else {
            alert("❌ 找不到符合格式的報價資料，請確認是否為標準的工程報價單格式。");
        }
        loading.style.display = 'none';
        importOldExcelInput.value = '';
    });

    function readExcelFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const data = new Uint8Array(e.target.result);
                    const workbook = XLSX.read(data, { type: 'array' });
                    const firstSheetName = workbook.SheetNames[0];
                    const worksheet = workbook.Sheets[firstSheetName];
                    const json = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
                    resolve(json);
                } catch (err) { reject(err); }
            };
            reader.onerror = reject;
            reader.readAsArrayBuffer(file);
        });
    }

    function parseOldExcelToProject(dataArray, fileName) {
        const project = {
            id: 'proj_' + Date.now() + Math.floor(Math.random() * 1000),
            docDate: new Date().toISOString().slice(0, 10),
            clientName: '', clientPhone: '',
            projectName: fileName.replace(/\.[^/.]+$/, ""),
            designerName: CONFIG.designer.name, designerPhone: CONFIG.designer.phone,
            companyPhone: CONFIG.company.phone, companyId: CONFIG.company.taxId,
            projectAddress: '', companyAddress: CONFIG.company.address,
            mgmtFeePct: CONFIG.defaults.managementFeePercent,
            taxPct: CONFIG.defaults.taxPercent,
            items: [], summaryRemarks: [], grandTotal: 0
        };

        let currentCatIndex = CONFIG.otherCategoryIndex;

        for (let i = 0; i < dataArray.length; i++) {
            const row = dataArray[i];
            if (!row || row.length === 0) continue;

            const rowStr = row.map(cell => String(cell || '')).join('');

            if (rowStr.includes('客戶姓名')) {
                row.forEach(cell => {
                    const text = String(cell || '');
                    if (text.includes('客戶姓名')) {
                        const namePart = text.split('/').find(p => p.includes('客戶姓名'));
                        if (namePart) project.clientName = namePart.replace(/客戶姓名\s*[:：]?\s*/, '').trim();
                    }
                });
            }
            if (rowStr.includes('案件名稱')) {
                row.forEach(cell => {
                    const text = String(cell || '');
                    if (text.includes('案件名稱')) {
                        const namePart = text.split('/').find(p => p.includes('案件名稱'));
                        if (namePart) project.projectName = namePart.replace(/案件名稱\s*[:：]?\s*/, '').trim();
                    }
                });
            }

            const foundCatIdx = categories.findIndex(c => {
                const pureName = c.split('. ')[1].replace(/\s+/g, '');
                return rowStr.includes(pureName);
            });
            if (foundCatIdx !== -1) { currentCatIndex = foundCatIdx; continue; }

            const itemName = row[2];
            const itemQty = parseFloat(row[4]);

            if (itemName && typeof itemName === 'string' && itemName !== '工程項目' && !isNaN(itemQty)) {
                let cost = parseFloat(row[14]) || 0;
                const margin = parseFloat(row[15]) || CONFIG.defaults.defaultMargin;
                const remark = String(row[7] || '').trim();

                const clientPrice = parseFloat(row[5]);
                if (cost === 0 && !isNaN(clientPrice) && clientPrice > 0) {
                    cost = Math.round(clientPrice / margin);
                }

                project.items.push({
                    catIndex: currentCatIndex,
                    range: String(row[0] || '').trim(),
                    name: itemName.trim(),
                    unit: String(row[3] || '式').trim(),
                    qty: itemQty,
                    cost,
                    margin,
                    remark,
                    amount: 0
                });
            }
        }
        return project;
    }

    // ========================================================================
    // PDF 匯出（瀏覽器原生列印，字 100% 向量清晰）
    // 流程：點按鈕 → 自動展開所有類別 → 跳出列印對話框 → 用戶選「另存為 PDF」
    // ========================================================================
    let pdfPrintCleanupState = null;

    document.getElementById('btnExportPDF').addEventListener('click', async () => {
        // 先切到客戶版（隱藏內部成本）
        const wasInternalVisible = state.isInternalVisible;
        if (wasInternalVisible) toggleBtn.click();

        // 展開所有收起來的類別
        const categoriesState = [];
        document.querySelectorAll('.category-block').forEach((block) => {
            const content = block.querySelector('.category-content');
            const btn = block.querySelector('.btn-collapse');
            if (content) {
                const isHidden = content.classList.contains('hidden');
                categoriesState.push({ content, btn, isHidden });
                if (isHidden) {
                    content.classList.remove('hidden');
                    if (btn) btn.textContent = '收合 －';
                }
            }
        });

        // textarea 換成 div（textarea 在列印時會印出框，不會印出內容）
        document.querySelectorAll('#pdf-export-area textarea').forEach(el => {
            const div = document.createElement('div');
            div.className = 'pdf-textarea-replacement';
            div.innerHTML = escapeHtml(el.value).replace(/\n/g, '<br>');
            el.parentNode.insertBefore(div, el);
            el.style.display = 'none';
        });

        // 把 input 的 value 同步到 attribute（避免列印時 input 顯示空白）
        document.querySelectorAll('#pdf-export-area input').forEach(el => {
            el.setAttribute('value', el.value);
        });

        // 標記空類別（CSS 用這個 class 跳過強制換頁）
        document.querySelectorAll('.main-category').forEach(block => {
            if (!block.querySelector('tbody tr')) {
                block.classList.add('pdf-empty-category');
            }
        });

        // 暫存還原所需狀態（給 afterprint 用）
        pdfPrintCleanupState = { wasInternalVisible, categoriesState };

        // 等 layout reflow，再觸發列印
        await new Promise(r => setTimeout(r, 200));
        window.print();
    });

    // 列印對話框關閉後（無論用戶選擇列印或取消）還原網頁狀態
    window.addEventListener('afterprint', () => {
        if (!pdfPrintCleanupState) return;

        document.querySelectorAll('.pdf-textarea-replacement').forEach(div => div.remove());
        document.querySelectorAll('#pdf-export-area textarea').forEach(el => el.style.display = '');
        document.querySelectorAll('.pdf-empty-category').forEach(block => block.classList.remove('pdf-empty-category'));

        pdfPrintCleanupState.categoriesState.forEach(s => {
            if (s.isHidden) {
                s.content.classList.add('hidden');
                if (s.btn) s.btn.textContent = '展開 ＋';
            }
        });

        if (pdfPrintCleanupState.wasInternalVisible) toggleBtn.click();

        pdfPrintCleanupState = null;
    });

    // ========================================================================
    // 雲端備份與還原
    // ========================================================================
    document.getElementById('btnExportBackup').addEventListener('click', async () => {
        loading.style.display = 'flex';
        loadingText.innerText = '正在從雲端打包資料...';
        try {
            const allData = await getCloudProjects();
            if (allData.length === 0) {
                alert("雲端目前沒有資料可以備份喔！");
                loading.style.display = 'none';
                return;
            }
            const dataStr = JSON.stringify(allData, null, 2);
            const blob = new Blob([dataStr], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            const today = new Date().toISOString().slice(0, 10);
            a.download = `${CONFIG.company.name}_雲端備份_${today}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            alert(`✅ 成功備份 ${allData.length} 筆案場資料！\n檔案已下載至您的電腦。`);
        } catch (err) {
            console.error("備份失敗:", err);
            alert("備份失敗，請確認網路連線。");
        } finally {
            loading.style.display = 'none';
        }
    });

    document.getElementById('btnImportBackup').addEventListener('click', () => importInput.click());

    importInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async (event) => {
            try {
                const importedData = JSON.parse(event.target.result);
                if (!Array.isArray(importedData)) { alert("檔案格式錯誤！"); return; }
                if (!confirm(`系統偵測到 ${importedData.length} 筆案場資料。\n\n請問確定要還原到雲端嗎？（這將會覆蓋同名案場）`)) {
                    importInput.value = '';
                    return;
                }

                loading.style.display = 'flex';
                loadingText.innerText = '正在將資料上傳還原至雲端...';

                for (const project of importedData) {
                    await saveProjectToCloud(project);
                }

                alert("✅ 系統還原成功！資料已上傳至雲端。");
                await fetchProjectsFromCloud();
            } catch (error) {
                console.error(error);
                alert("匯入失敗，請確認檔案格式是否正確或損毀。");
            } finally {
                loading.style.display = 'none';
                importInput.value = '';
            }
        };
        reader.readAsText(file);
    });

    // ========================================================================
    // Excel 智慧貼上
    // ========================================================================
    function openPasteModal(tbodyElement) {
        state.currentPasteTbody = tbodyElement;
        pasteArea.value = '';
        pasteModal.style.display = 'flex';
        setTimeout(() => pasteArea.focus(), 100);
    }

    document.getElementById('btnCancelPaste').addEventListener('click', () => {
        pasteModal.style.display = 'none';
        state.currentPasteTbody = null;
    });

    document.getElementById('btnConfirmPaste').addEventListener('click', () => {
        const text = pasteArea.value;
        if (!text.trim() || !state.currentPasteTbody) {
            pasteModal.style.display = 'none';
            return;
        }

        const lines = text.split(/\r?\n/);
        lines.forEach(line => {
            if (!line.trim()) return;
            const cols = line.split('\t');

            if (cols.includes('工程項目') || cols.includes('單價成本') || cols.includes('加成總和')) return;
            if (cols.length < 3 && !cols[0]) return;

            // 偵測是否為「無範圍欄」格式，動態偏移
            let offset = 0;
            if ((cols[1] && ['式', '坪', '尺', '組', 'm', 'm2', '才'].includes(cols[1].trim())) ||
                (!isNaN(parseFloat(cols[2])) && isNaN(parseFloat(cols[4])))) {
                offset = -2;
            }

            const getCol = (letter) => {
                const map = { 'A':0, 'B':1, 'C':2, 'D':3, 'E':4, 'F':5, 'G':6, 'H':7, 'I':8, 'J':9, 'K':10, 'L':11, 'M':12, 'N':13, 'O':14, 'P':15, 'Q':16 };
                const idx = map[letter] + offset;
                return (idx >= 0 && idx < cols.length && cols[idx]) ? cols[idx].trim() : '';
            };

            const range = getCol('A');
            const name = getCol('C');
            const unit = getCol('D') || '式';
            const qty = parseFloat(getCol('E')) || 1;
            const remark = getCol('H');

            const rawCost = parseFloat(getCol('O'));
            const rawMargin = parseFloat(getCol('P'));
            let cost = isNaN(rawCost) ? 0 : rawCost;
            const margin = isNaN(rawMargin) ? CONFIG.defaults.defaultMargin : rawMargin;

            if (cost === 0) {
                const clientPrice = parseFloat(getCol('F')) || 0;
                if (clientPrice > 0) cost = Math.round(clientPrice / margin);
            }

            if (!name) return;

            appendItemRow(state.currentPasteTbody, { range, name, unit, qty, cost, margin, remark });
        });

        calculateGrandTotals();
        setDirty();
        resizeAllTextareas();
        pasteModal.style.display = 'none';
    });

    // ========================================================================
    // 匯入清單：軟裝清單（ffe.html）與標單（boq.html）共用，依類別加到各表格最後
    // ========================================================================
    const ffeModal = document.getElementById('ffeModal');
    const ffeArea = document.getElementById('ffeArea');
    const ffePreview = document.getElementById('ffePreview');
    const pastCost = document.getElementById('pastCost');
    const pastCostRow = document.getElementById('pastCostRow');
    const btnConfirmFfe = document.getElementById('btnConfirmFfe');
    let importRows = [];

    // 同名同單位的工項，取最近一次報價用過的成本
    function findPastCost(item) {
        const norm = (v) => String(v ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
        return state.pastProjectsDB
            .filter(r => Number(r.cost) > 0 && norm(r.item) === norm(item.name) && norm(r.unit) === norm(item.unit))
            .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
    }

    function readImport(str) {
        const kit = BOQ.isBoq(str) ? BOQ : FFE;
        return kit.parse(str, categories).items.filter(it => it.include).map(it => {
            const item = kit.toQuoteItem(it);
            return { cat: FFE.catIndexOf(it.category, categories), item, open: kit.unconfirmed(it), past: item.cost ? null : findPastCost(item) };
        });
    }

    function renderImportPreview() {
        const counts = categories.map((c, i) => [c, importRows.filter(r => r.cat === i).length]).filter(([, n]) => n);
        const open = importRows.reduce((n, r) => n + r.open, 0);
        const noQty = importRows.filter(r => !r.item.qty).length;
        const past = importRows.filter(r => r.past).length;
        const noCost = importRows.filter(r => !r.item.cost && !(pastCost.checked && r.past)).length;
        pastCostRow.hidden = !past;
        document.getElementById('pastCostText').textContent = `有 ${past} 項在過去的報價找到同名同單位的成本，先帶入最近一次的`;
        ffePreview.textContent = importRows.length ? `會加入 ${importRows.length} 項：${counts.map(([c, n]) => `${c} ${n} 項`).join('、')}。`
            + (open ? `有 ${open} 處未確認，會寫在備註，客戶版 PDF 也看得到。` : '')
            + (noQty ? `${noQty} 項沒有數量。` : '')
            + (noCost ? `${noCost} 項沒有成本，金額先是 0。` : '') : '';
        btnConfirmFfe.disabled = !importRows.length;
    }

    function openImportModal(kind) {
        const boq = kind === 'boq';
        document.getElementById('ffeTitle').textContent = boq ? '匯入標單' : '匯入軟裝清單';
        const link = document.getElementById('ffeLink');
        link.textContent = boq ? '看圖面建標單' : '效果圖轉軟裝清單';
        link.href = boq ? 'boq.html' : 'ffe.html';
        ffeArea.value = '';
        importRows = [];
        pastCost.checked = false;
        renderImportPreview();
        ffeModal.style.display = 'flex';
        setTimeout(() => ffeArea.focus(), 100);
    }
    document.getElementById('btnImportFfe').addEventListener('click', () => openImportModal('ffe'));
    document.getElementById('btnImportBoq').addEventListener('click', () => openImportModal('boq'));
    document.getElementById('btnCancelFfe').addEventListener('click', () => { ffeModal.style.display = 'none'; });
    pastCost.addEventListener('change', renderImportPreview);

    ffeArea.addEventListener('input', () => {
        importRows = [];
        let error = '';
        if (ffeArea.value.trim()) {
            try { importRows = readImport(ffeArea.value); } catch (err) { error = err.message; }
        }
        renderImportPreview();
        if (error) ffePreview.textContent = error;
    });

    btnConfirmFfe.addEventListener('click', () => {
        importRows.forEach(({ cat, item, past }) => {
            const block = document.querySelector(`.main-category[data-index="${cat}"]`);
            appendItemRow(block.querySelector('tbody'), pastCost.checked && past ? { ...item, cost: Number(past.cost) } : item);
            block.querySelector('.category-content').classList.remove('hidden');
            block.querySelector('.btn-collapse').textContent = '收合 －';
        });
        calculateGrandTotals();
        setDirty();
        resizeAllTextareas();
        ffeModal.style.display = 'none';
    });

    // ========================================================================
    // 收集當前 form 內所有資料成 project 物件（給「儲存到雲端」跟自動儲存共用）
    // ========================================================================
    function collectProjectData() {
        const projectData = {
            id: state.currentDocId || 'proj_' + Date.now(),
            docDate: document.getElementById('docDate').value,
            clientName: document.getElementById('clientName').value,
            clientPhone: document.getElementById('clientPhone').value,
            projectName: document.getElementById('projectName').value,
            designerName: document.getElementById('designerName').value,
            designerPhone: document.getElementById('designerPhone').value,
            companyPhone: document.getElementById('companyPhone').value,
            companyId: document.getElementById('companyId').value,
            projectAddress: document.getElementById('projectAddress').value,
            companyAddress: document.getElementById('companyAddress').value,
            mgmtFeePct: parseFloat(document.getElementById('managementFeePct').value) || 0,
            mgmtFeeRemark: document.getElementById('mgmtFeeRemark').value,
            taxPct: parseFloat(document.getElementById('taxPct').value) || 0,
            taxRemark: document.getElementById('taxRemark').value,
            grandTotal: parseFloat(document.getElementById('grandTotalText').textContent.replace(/,/g, '')) || 0,
            items: [],
            summaryRemarks: []
        };

        document.querySelectorAll('#summaryTable tbody tr').forEach((row, index) => {
            const rem = row.querySelector('.sum-remark').value;
            if (rem) projectData.summaryRemarks.push({ index, text: rem });
        });

        document.querySelectorAll('.main-category').forEach((block, catIndex) => {
            block.querySelectorAll('tbody tr').forEach(row => {
                const itemName = row.querySelector('.item-name').value.trim();
                if (itemName) {
                    projectData.items.push({
                        catIndex,
                        range: row.querySelector('td:nth-child(1) input').value,
                        name: itemName,
                        unit: row.querySelector('.unit').value,
                        qty: parseFloat(row.querySelector('.qty').value) || 0,
                        amount: parseFloat(row.querySelector('.client-amount').value) || 0,
                        remark: row.querySelector('.remark').value,
                        cost: parseFloat(row.querySelector('.cost').value) || 0,
                        margin: parseFloat(row.querySelector('.margin').value) || 1
                    });
                }
            });
        });

        return projectData;
    }

    // ========================================================================
    // 「☁️ 儲存至雲端」按鈕（手動立即同步，跳過 3 秒 debounce）
    // ========================================================================
    document.getElementById('btnSaveToCloud').addEventListener('click', async () => {
        clearTimeout(cloudSaveTimer);
        const wasNewProject = !state.currentDocId;
        const projectData = collectProjectData();

        if (wasNewProject) {
            state.currentDocId = projectData.id;
            document.getElementById('currentDocIdDisplay').textContent = projectData.projectName || '未命名案場';
        }

        loading.style.display = 'flex';
        loadingText.innerText = '正在安全儲存至雲端...';
        setSaveStatus('saving');

        try {
            await saveProjectToCloud(projectData);
            if (wasNewProject) clearDraftFromLocalStorage(null);
            clearDraftFromLocalStorage(state.currentDocId);
            clearDirty();
            alert("✅ 案場儲存成功！資料已同步至雲端資料庫。");
        } catch (error) {
            console.error("雲端儲存失敗:", error);
            setSaveStatus('offline');
            alert("❌ 儲存失敗，請檢查網路連線。\n（資料已備份到瀏覽器本機，下次連上網會自動同步）");
        } finally {
            loading.style.display = 'none';
        }
    });

    // ========================================================================
    // 頁面切換與導覽
    // ========================================================================
    document.getElementById('btnGoToNewProject').addEventListener('click', () => {
        state.currentDocId = null;
        clearDirty();

        // 偵測新案場是否有未同步草稿，有就還原（避免用戶上次打到一半關掉的內容遺失）
        const draft = loadDraftFromLocalStorage(null);
        if (draft && confirm('偵測到上次未完成的新案場草稿，要還原嗎？\n\n（按取消會建立新的空白案場，舊草稿會清掉）')) {
            loadProjectToEditor(null, draft);
            return;
        }
        if (draft) clearDraftFromLocalStorage(null); // 用戶選不還原，清掉舊草稿

        document.getElementById('currentDocIdDisplay').textContent = '新案場';
        document.getElementById('docDate').valueAsDate = new Date();
        document.getElementById('clientName').value = '';
        document.getElementById('clientPhone').value = '';
        document.getElementById('projectName').value = '';
        document.getElementById('projectAddress').value = '';
        document.getElementById('managementFeePct').value = CONFIG.defaults.managementFeePercent;
        document.getElementById('mgmtFeeRemark').value = '';
        document.getElementById('taxPct').value = CONFIG.defaults.taxPercent;
        document.getElementById('taxRemark').value = '';

        initTables();
        calculateGrandTotals();

        document.getElementById('page-dashboard').classList.remove('active');
        document.getElementById('page-quotation').classList.add('active');
    });

    document.getElementById('btnBackToDashboard').addEventListener('click', async () => {
        if (state.isDirty) {
            if (!confirm("⚠️ 您有未儲存的變更！\n確定要放棄編輯並返回首頁嗎？")) return;
        }
        document.getElementById('page-quotation').classList.remove('active');
        document.getElementById('page-dashboard').classList.add('active');
        await fetchProjectsFromCloud();
    });

    toggleBtn.addEventListener('click', () => {
        state.isInternalVisible = !state.isInternalVisible;
        document.querySelectorAll('.internal-col, .bulk-margin-group').forEach(el => {
            if (state.isInternalVisible) el.classList.remove('hidden');
            else el.classList.add('hidden');
        });
        toggleBtn.textContent = state.isInternalVisible ? '隱藏內部成本 (切換為客戶版)' : '顯示內部成本 (切換為內部版)';
        toggleBtn.classList.toggle('client-mode', !state.isInternalVisible);
    });

    // ========================================================================
    // 自動完成下拉
    // ========================================================================
    function closeAllLists() {
        document.querySelectorAll('.autocomplete-list').forEach(list => list.remove());
    }

    document.addEventListener("click", (e) => {
        if (!e.target.classList.contains('item-name')) closeAllLists();
    });

    // ========================================================================
    // 編輯頁的 click / input 事件委派
    // ========================================================================
    document.getElementById('page-quotation').addEventListener('click', (e) => {
        if (e.target.classList.contains('btn-collapse') ||
            (e.target.closest('.category-header') && !e.target.classList.contains('btn-add') &&
             !e.target.closest('.summary-block') && !e.target.closest('.bulk-margin-group') &&
             !e.target.classList.contains('btn-paste-excel'))) {
            const block = e.target.closest('.category-block');
            const content = block.querySelector('.category-content');
            content.classList.toggle('hidden');
            block.querySelector('.btn-collapse').textContent = content.classList.contains('hidden') ? '展開 ＋' : '收合 －';
        }

        if (e.target.classList.contains('btn-bulk-margin')) {
            const block = e.target.closest('.category-block');
            const bulkMarginValue = parseFloat(block.querySelector('.bulk-margin-input').value) || 1;
            block.querySelectorAll('tbody tr').forEach(row => {
                row.querySelector('.margin').value = bulkMarginValue.toFixed(2);
                updateRowCalculations(row);
            });
            calculateGrandTotals();
            setDirty();
        }

        if (e.target.classList.contains('btn-paste-excel')) {
            const tbody = e.target.closest('.category-block').querySelector('tbody');
            openPasteModal(tbody);
        }

        if (e.target.classList.contains('btn-add')) {
            const tbody = e.target.closest('.category-block').querySelector('tbody');
            appendItemRow(tbody);
            calculateGrandTotals();
            setDirty();
        }

        if (e.target.classList.contains('btn-copy-last')) {
            const tbody = e.target.closest('.category-block').querySelector('tbody');
            const lastRow = tbody.querySelector('tr:last-child');
            if (lastRow) {
                const item = {
                    range: lastRow.querySelector('td:nth-child(1) input').value,
                    name: lastRow.querySelector('.item-name').value,
                    unit: lastRow.querySelector('.unit').value,
                    qty: parseFloat(lastRow.querySelector('.qty').value) || 1,
                    amount: parseFloat(lastRow.querySelector('.client-amount').value) || 0,
                    remark: lastRow.querySelector('.remark').value,
                    cost: parseFloat(lastRow.querySelector('.cost').value) || 0,
                    margin: parseFloat(lastRow.querySelector('.margin').value) || CONFIG.defaults.defaultMargin
                };
                appendItemRow(tbody, item);
            } else {
                appendItemRow(tbody);
            }
            calculateGrandTotals();
            setDirty();
            resizeAllTextareas();
        }

        if (e.target.classList.contains('btn-delete')) {
            e.target.closest('tr').remove();
            calculateGrandTotals();
            setDirty();
        }
    });

    document.getElementById('page-quotation').addEventListener('input', (e) => {
        setDirty();

        if (e.target.id === 'managementFeePct' || e.target.id === 'taxPct') {
            calculateGrandTotals();
            return;
        }

        if (e.target.classList.contains('item-name')) {
            const val = e.target.value.trim();
            closeAllLists();
            if (!val) return;

            const uniqueMatches = [];
            const seen = new Set();
            state.pastProjectsDB.filter(record => record.item.includes(val)).forEach(match => {
                const key = match.item + match.cost + match.margin;
                if (!seen.has(key)) { seen.add(key); uniqueMatches.push(match); }
            });

            const stdMatches = state.stdItems.filter(s => s.name && (s.name.includes(val) || (s.aliases || []).some(a => a.includes(val)))).slice(0, 8);
            if (uniqueMatches.length === 0 && stdMatches.length === 0) return;
            const list = document.createElement("div");
            list.setAttribute("class", "autocomplete-list");
            e.target.parentNode.appendChild(list);

            stdMatches.forEach(std => {
                const itemDiv = document.createElement("div");
                itemDiv.setAttribute("class", "autocomplete-item");
                itemDiv.innerHTML = `<strong>${escapeHtml(std.name)}</strong>（${escapeHtml(std.unit || '式')}）<br><small>✅ 標準工項｜${escapeHtml(std.category || '')}</small>`;
                itemDiv.addEventListener("click", () => {
                    const row = e.target.closest('tr');
                    row.querySelector('.item-name').value = std.name;
                    row.querySelector('.unit').value = std.unit || '式';
                    closeAllLists();
                    updateRowCalculations(row);
                    calculateGrandTotals();
                });
                list.appendChild(itemDiv);
            });

            uniqueMatches.forEach(match => {
                const itemDiv = document.createElement("div");
                itemDiv.setAttribute("class", "autocomplete-item");
                const dateDisplay = match.date || '無日期';
                itemDiv.innerHTML = `<strong>${escapeHtml(match.item)}</strong><br><small>📁 <span class="highlight-project">${escapeHtml(match.name)}</span> (${escapeHtml(dateDisplay)}) ｜ 成本：${escapeHtml(match.cost)} / 成數：${escapeHtml(match.margin)}</small>`;
                itemDiv.addEventListener("click", () => {
                    const row = e.target.closest('tr');
                    row.querySelector('.item-name').value = match.item;
                    row.querySelector('.unit').value = match.unit;
                    row.querySelector('.cost').value = match.cost;
                    row.querySelector('.margin').value = match.margin;

                    const remarkField = row.querySelector('.remark');
                    remarkField.value = match.remark;
                    remarkField.style.height = 'auto';
                    remarkField.style.height = remarkField.scrollHeight + 'px';

                    closeAllLists();
                    updateRowCalculations(row);
                    calculateGrandTotals();
                });
                list.appendChild(itemDiv);
            });
        }

        if (e.target.tagName === 'INPUT' && !e.target.classList.contains('item-name') && e.target.closest('tbody')) {
            const row = e.target.closest('tr');
            if (e.target.classList.contains('qty')) row.querySelector('.internal-qty').value = e.target.value;
            else if (e.target.classList.contains('internal-qty')) row.querySelector('.qty').value = e.target.value;

            if (e.target.classList.contains('client-amount')) {
                const amount = parseFloat(e.target.value) || 0;
                const qty = parseFloat(row.querySelector('.qty').value) || 1;
                const cost = parseFloat(row.querySelector('.cost').value) || 0;

                const newClientPrice = qty > 0 ? Math.round(amount / qty) : 0;
                row.querySelector('.client-price').textContent = newClientPrice.toLocaleString();

                const internalCostTotal = Math.round(cost * qty);
                if (internalCostTotal > 0) {
                    const newMargin = amount / internalCostTotal;
                    row.querySelector('.margin').value = newMargin.toFixed(2);
                }
                row.querySelector('.margin-total-price').textContent = amount.toLocaleString();
                calculateGrandTotals();
            } else {
                updateRowCalculations(row);
                calculateGrandTotals();
            }
        }
    });

    // ========================================================================
    // 鍵盤快捷鍵：Enter 新增列、Ctrl/Cmd+S 立即雲端同步
    // ========================================================================
    document.getElementById('page-quotation').addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey) return;
        if (e.target.tagName !== 'INPUT') return;
        const tr = e.target.closest('tr');
        const tbody = e.target.closest('tbody');
        const block = e.target.closest('.main-category');
        if (!tr || !tbody || !block) return;

        e.preventDefault();
        appendItemRow(tbody);
        calculateGrandTotals();
        setDirty();
        const newRow = tbody.querySelector('tr:last-child');
        const firstInput = newRow && newRow.querySelector('input');
        if (firstInput) firstInput.focus();
    });

    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
            const editing = document.getElementById('page-quotation').classList.contains('active');
            if (!editing) return;
            e.preventDefault();
            document.getElementById('btnSaveToCloud').click();
        }
    });

    // ========================================================================
    // 程式進入點
    // ========================================================================
    initTables();
    fetchProjectsFromCloud();

})();
