/* ============================================================================
 * Vou anotar — recursos adicionais
 * Orçamentos, resumo do mês, recorrência automática, desfazer, lançamento
 * rápido, importação de extrato (OFX/CSV), atalhos e aviso de nova versão.
 * Usa as funções e variáveis globais de app.js (db, currentUser, transactions,
 * contasFixas, formatCurrency, getCategoryLabel, showTab, showModal, closeModal…).
 * ========================================================================== */
(function () {
    'use strict';

    const EXPENSE_CATEGORIES = ['alimentacao', 'mercado', 'combustivel', 'manutencao_veiculo', 'transporte',
        'moradia', 'saude', 'educacao', 'lazer', 'outros'];
    const ALL_CATEGORIES = [...EXPENSE_CATEGORIES, 'salario', 'freelance', 'investimentos'];
    // Ícone da conta fixa -> categoria do lançamento
    const CF_ICON_TO_CATEGORY = { '🏠': 'moradia', '💡': 'moradia', '💧': 'moradia', '📱': 'outros', '🌐': 'outros',
        '🚗': 'transporte', '🏥': 'saude', '📚': 'educacao', '🎬': 'lazer', '💳': 'outros', '🏋': 'saude', '📦': 'outros' };

    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = v => formatCurrency(v);
    const ymOf = d => String(d || '').slice(0, 7);
    const todayISO = () => (typeof getTodayInBrasiliaISO === 'function' ? getTodayInBrasiliaISO() : new Date().toISOString().slice(0, 10));
    const nowHM = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    const activeTxs = () => (typeof getActiveTransactions === 'function' ? getActiveTransactions() : []);
    const norm = s => String(s || '').toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/&amp;/g, '&').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    function shiftYM(ym, delta) {
        const [y, m] = ym.split('-').map(Number);
        const d = new Date(y, m - 1 + delta, 1);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    }
    function monthName(ym) {
        const [y, m] = ym.split('-').map(Number);
        return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long' });
    }
    function selectedYM() { return window.dashSelectedYearMonth || todayISO().slice(0, 7); }

    /* ------------------------------------------------------------------ */
    /* Toast com ação (Desfazer)                                           */
    /* ------------------------------------------------------------------ */
    let toastTimer = null;
    function toast(message, actionLabel, onAction, ms) {
        let el = $('vaToast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'vaToast';
            el.className = 'va-toast';
            el.setAttribute('role', 'status');
            el.setAttribute('aria-live', 'polite');
            document.body.appendChild(el);
        }
        el.innerHTML = `<span class="va-toast-msg">${esc(message)}</span>` +
            (actionLabel ? `<button type="button" class="va-toast-btn">${esc(actionLabel)}</button>` : '');
        if (actionLabel) el.querySelector('.va-toast-btn').onclick = () => { hide(); onAction && onAction(); };
        function hide() { el.classList.remove('show'); clearTimeout(toastTimer); }
        requestAnimationFrame(() => el.classList.add('show'));
        clearTimeout(toastTimer);
        toastTimer = setTimeout(hide, ms || 5000);
    }
    window.vaToast = toast;

    /* ------------------------------------------------------------------ */
    /* Excluir com Desfazer (sem janela de confirmação)                    */
    /* ------------------------------------------------------------------ */
    window.deleteTransaction = function (id) {
        if (!id) return;
        const docId = String(id);
        if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
        db.collection('transactions').doc(docId).update({ deleted: true, deletedAt: new Date().toISOString() })
            .then(() => toast('Lançamento movido para a lixeira', 'Desfazer', () => {
                db.collection('transactions').doc(docId).update({ deleted: false, deletedAt: null })
                    .then(() => toast('Lançamento restaurado'))
                    .catch(() => showNotification('Não foi possível desfazer', 'error'));
            }))
            .catch(err => { console.error('Erro ao excluir:', err); showNotification('Erro ao excluir', 'error'); });
    };

    /* ------------------------------------------------------------------ */
    /* Configurações do usuário (orçamentos)                               */
    /* ------------------------------------------------------------------ */
    let budgets = {};
    let settingsUnsub = null;
    function listenSettings(user) {
        if (settingsUnsub) { settingsUnsub(); settingsUnsub = null; }
        budgets = {};
        if (!user) return;
        settingsUnsub = db.collection('userSettings').doc(user.uid).onSnapshot(doc => {
            const data = doc.exists ? doc.data() : {};
            budgets = (data && typeof data.budgets === 'object' && data.budgets) || {};
            renderDashboardExtras();
        }, err => console.warn('Orçamentos indisponíveis:', err && err.code));
    }

    function saveBudgets(next) {
        if (!currentUser) return Promise.reject(new Error('sem login'));
        return db.collection('userSettings').doc(currentUser.uid)
            .set({ userId: currentUser.uid, budgets: next, updatedAt: new Date().toISOString() }, { mergeFields: ['userId', 'budgets', 'updatedAt'] });
    }

    function spentByCategory(ym) {
        const out = {};
        for (const tx of activeTxs()) {
            if (tx.type !== 'expense' || ymOf(tx.date) !== ym) continue;
            out[tx.category] = (out[tx.category] || 0) + (Number(tx.value) || 0);
        }
        return out;
    }

    /* ------------------------------------------------------------------ */
    /* Início: Orçamentos + Resumo do mês                                   */
    /* ------------------------------------------------------------------ */
    function ensureDashboardSections() {
        const actions = document.querySelector('#dashboard .dx-actions');
        if (!actions || $('vaBudgetsSection')) return !!actions;
        actions.insertAdjacentHTML('afterend', `
            <section class="dx-section" id="vaBudgetsSection">
                <header class="dx-section-head">
                    <h3>Orçamentos</h3>
                    <button type="button" class="dx-link" onclick="vaOpenBudgets()">Editar</button>
                </header>
                <div id="vaBudgetsContent"></div>
            </section>
            <section class="dx-section" id="vaInsightsSection">
                <header class="dx-section-head"><h3 id="vaInsightsTitle">Resumo do mês</h3></header>
                <div id="vaInsightsContent"></div>
            </section>`);
        return true;
    }

    let renderQueued = false;
    function renderDashboardExtras() {
        if (renderQueued) return;
        renderQueued = true;
        requestAnimationFrame(() => {
            renderQueued = false;
            if (!ensureDashboardSections()) return;
            const allMode = window.dashFilterMode === 'all';
            $('vaBudgetsSection').hidden = allMode;
            $('vaInsightsSection').hidden = allMode;
            if (allMode) return;
            renderBudgets();
            renderInsights();
        });
    }

    function renderBudgets() {
        const box = $('vaBudgetsContent');
        if (!box) return;
        const ym = selectedYM();
        const spent = spentByCategory(ym);
        const cats = Object.keys(budgets).filter(c => Number(budgets[c]) > 0);
        if (!cats.length) {
            box.innerHTML = `<div class="va-empty">
                <p>Defina um limite mensal por categoria e acompanhe quanto ainda pode gastar.</p>
                <button type="button" class="va-btn" onclick="vaOpenBudgets()">Criar orçamento</button></div>`;
            return;
        }
        const rows = cats.map(c => {
            const limit = Number(budgets[c]);
            const used = spent[c] || 0;
            const pct = limit ? used / limit : 0;
            return { c, limit, used, pct };
        }).sort((a, b) => b.pct - a.pct);
        const totalLimit = rows.reduce((s, r) => s + r.limit, 0);
        const totalUsed = rows.reduce((s, r) => s + r.used, 0);
        box.innerHTML = `<div class="va-budget-total">
                <span>${money(totalUsed)} de ${money(totalLimit)}</span>
                <strong class="${totalUsed > totalLimit ? 'over' : ''}">${totalUsed > totalLimit ? 'Acima em ' + money(totalUsed - totalLimit) : 'Resta ' + money(totalLimit - totalUsed)}</strong>
            </div>` + rows.map(r => {
            const state = r.pct >= 1 ? 'over' : r.pct >= 0.8 ? 'warn' : 'ok';
            const left = r.limit - r.used;
            return `<button type="button" class="va-budget ${state}" onclick="vaShowCategory('${esc(r.c)}')">
                <div class="va-budget-row"><span class="va-budget-name">${getCategoryLabel(r.c)}</span>
                <span class="va-budget-val">${left >= 0 ? 'resta ' + money(left) : 'passou ' + money(-left)}</span></div>
                <div class="va-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(r.pct * 100)}"
                    aria-label="${esc(getCategoryLabel(r.c))}: ${Math.round(r.pct * 100)}% do orçamento">
                    <i style="width:${Math.min(100, r.pct * 100).toFixed(1)}%"></i></div>
                <div class="va-budget-sub">${money(r.used)} de ${money(r.limit)} · ${Math.round(r.pct * 100)}%</div>
            </button>`;
        }).join('');
    }

    window.vaShowCategory = function (cat) {
        showTab('transactions');
        const q = $('transactionsQuery'), m = $('transactionsMonth'), ty = $('transactionsType');
        if (q) q.value = (typeof getCategoryLabel === 'function' ? getCategoryLabel(cat) : cat).replace(/^[^\p{L}]+/u, '');
        if (m) m.value = selectedYM();
        if (ty) ty.value = 'expense';
        if (typeof updateTransactionsList === 'function') updateTransactionsList();
    };

    function renderInsights() {
        const box = $('vaInsightsContent');
        if (!box) return;
        const ym = selectedYM();
        const prev = shiftYM(ym, -1);
        const cur = spentByCategory(ym), old = spentByCategory(prev);
        const sum = o => Object.values(o).reduce((s, v) => s + v, 0);
        const totalCur = sum(cur), totalOld = sum(old);
        $('vaInsightsTitle').textContent = 'Resumo de ' + monthName(ym);
        if (!totalCur && !totalOld) { box.innerHTML = '<div class="va-empty"><p>Sem despesas neste mês ainda.</p></div>'; return; }

        const items = [];
        // Ritmo: compara com o mesmo ponto do mês anterior quando o mês está em curso
        const isCurrent = ym === todayISO().slice(0, 7);
        if (totalOld > 0) {
            let base = totalOld, label = 'que em ' + monthName(prev);
            if (isCurrent) {
                const day = Number(todayISO().slice(8, 10));
                base = activeTxs().filter(t => t.type === 'expense' && ymOf(t.date) === prev && Number(t.date.slice(8, 10)) <= day)
                    .reduce((s, t) => s + (Number(t.value) || 0), 0);
                label = 'que até o dia ' + day + ' de ' + monthName(prev);
            }
            if (base > 0) {
                const diff = (totalCur - base) / base;
                const up = diff > 0;
                items.push(`<li class="${up ? 'neg' : 'pos'}"><b>${up ? '▲' : '▼'} ${Math.abs(Math.round(diff * 100))}%</b>
                    <span>${up ? 'mais' : 'menos'} gastos ${label}</span></li>`);
            }
        }
        // Maior variação por categoria
        let best = null;
        for (const c of new Set([...Object.keys(cur), ...Object.keys(old)])) {
            const d = (cur[c] || 0) - (old[c] || 0);
            if (!best || Math.abs(d) > Math.abs(best.d)) best = { c, d };
        }
        if (best && Math.abs(best.d) >= 1 && !isCurrent) {
            items.push(`<li class="${best.d > 0 ? 'neg' : 'pos'}"><b>${getCategoryLabel(best.c)}</b>
                <span>${best.d > 0 ? '+' : '−'}${money(Math.abs(best.d))} em relação a ${monthName(prev)}</span></li>`);
        }
        // Maiores despesas
        const top = activeTxs().filter(t => t.type === 'expense' && ymOf(t.date) === ym)
            .sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0)).slice(0, 3);
        const topHtml = top.length ? `<div class="va-top"><div class="va-top-title">Maiores despesas</div>` +
            top.map(t => `<div class="va-top-row"><span>${t.description || getCategoryLabel(t.category)}</span><strong>${money(t.value)}</strong></div>`).join('') +
            `</div>` : '';
        box.innerHTML = (items.length ? `<ul class="va-insights">${items.join('')}</ul>` : '') + topHtml;
    }

    /* Editor de orçamentos */
    window.vaOpenBudgets = function () {
        let modal = $('vaBudgetModal');
        if (!modal) {
            document.body.insertAdjacentHTML('beforeend', `
            <div class="modal-overlay" id="vaBudgetModal">
              <div class="modal va-sheet">
                <div class="modal-header"><h3 class="modal-title">Orçamento mensal</h3>
                  <button class="modal-close" aria-label="Fechar" onclick="closeModal('vaBudgetModal')">&times;</button></div>
                <p class="va-hint">Limite de gasto por mês. Deixe em branco para não acompanhar a categoria.</p>
                <div id="vaBudgetFields" class="va-budget-fields"></div>
                <div class="btn-group">
                  <button type="button" class="btn btn-primary" id="vaBudgetSave">Salvar</button>
                  <button type="button" class="btn btn-secondary" onclick="closeModal('vaBudgetModal')">Cancelar</button>
                </div>
              </div>
            </div>`);
            modal = $('vaBudgetModal');
            $('vaBudgetSave').onclick = () => {
                const next = {};
                modal.querySelectorAll('input[data-cat]').forEach(inp => {
                    const v = parseFloat(String(inp.value).replace(',', '.'));
                    if (v > 0 && isFinite(v)) next[inp.dataset.cat] = Math.round(v * 100) / 100;
                });
                saveBudgets(next).then(() => { closeModal('vaBudgetModal'); toast('Orçamento salvo'); })
                    .catch(() => showNotification('Não foi possível salvar o orçamento', 'error'));
            };
        }
        // Sugestão: média dos últimos 3 meses
        const ym = todayISO().slice(0, 7);
        const avg = {};
        for (let i = 1; i <= 3; i++) {
            const s = spentByCategory(shiftYM(ym, -i));
            for (const c in s) avg[c] = (avg[c] || 0) + s[c] / 3;
        }
        $('vaBudgetFields').innerHTML = EXPENSE_CATEGORIES.map(c => `
            <label class="va-budget-field"><span>${getCategoryLabel(c)}</span>
              <input type="number" inputmode="decimal" step="0.01" min="0" data-cat="${c}" class="form-input"
                value="${budgets[c] ? budgets[c] : ''}" placeholder="${avg[c] ? 'média ' + Math.round(avg[c]) : 'sem limite'}"></label>`).join('');
        showModal('vaBudgetModal');
    };

    /* Alerta ao atingir 80% / 100% do orçamento (uma vez por mês e categoria) */
    let lastTxCount = -1;
    function checkBudgetAlerts() {
        const list = activeTxs();
        if (lastTxCount === -1) { lastTxCount = list.length; return; } // não alerta na abertura
        if (list.length <= lastTxCount) { lastTxCount = list.length; return; }
        lastTxCount = list.length;
        const ym = todayISO().slice(0, 7);
        const spent = spentByCategory(ym);
        for (const c in budgets) {
            const limit = Number(budgets[c]);
            if (!(limit > 0)) continue;
            const pct = (spent[c] || 0) / limit;
            const level = pct >= 1 ? 100 : pct >= 0.8 ? 80 : 0;
            if (!level) continue;
            const key = `va_budget_alert_${currentUser && currentUser.uid}_${ym}_${c}`;
            if (Number(localStorage.getItem(key) || 0) >= level) continue;
            localStorage.setItem(key, String(level));
            toast(level === 100 ? `${getCategoryLabel(c)}: orçamento do mês estourado` : `${getCategoryLabel(c)}: 80% do orçamento usado`, null, null, 6000);
            break;
        }
    }

    /* ------------------------------------------------------------------ */
    /* Recorrência: contas fixas lançadas automaticamente                  */
    /* ------------------------------------------------------------------ */
    // Campo no formulário da conta fixa
    function ensureAutoField() {
        const form = $('addContaFixaForm');
        if (!form || $('cfAutoLaunch')) return;
        const group = form.querySelector('.btn-group');
        group.insertAdjacentHTML('beforebegin', `
            <div class="form-group">
              <label class="form-label" for="cfAutoLaunch">LANÇAR AUTOMATICAMENTE</label>
              <select id="cfAutoLaunch" class="form-select">
                <option value="">Não, só lembrar</option>
                <option value="expense">Sim, como despesa no vencimento</option>
                <option value="income">Sim, como receita no dia (ex.: salário)</option>
              </select>
            </div>`);
    }
    window.vaGetAutoLaunch = () => ($('cfAutoLaunch') ? $('cfAutoLaunch').value : '');
    window.vaSetAutoLaunch = v => { ensureAutoField(); if ($('cfAutoLaunch')) $('cfAutoLaunch').value = v || ''; };

    const attempted = new Set();
    let recurringTimer = null;
    function scheduleRecurring() {
        clearTimeout(recurringTimer);
        recurringTimer = setTimeout(runRecurring, 1500);
    }
    function runRecurring() {
        if (!currentUser || !navigator.onLine || typeof contasFixas === 'undefined') return;
        const today = todayISO();
        const ym = today.slice(0, 7);
        const [y, m] = ym.split('-').map(Number);
        const lastDay = new Date(y, m, 0).getDate();
        for (const cf of contasFixas) {
            if (!cf || !cf.autoLaunch || cf.isInstallment || cf.userId !== currentUser.uid) continue;
            if (cf.dueYear && cf.dueMonth && (cf.dueYear !== y || cf.dueMonth !== m)) continue;
            const day = Math.min(Number(cf.dueDay) || 1, lastDay);
            const dueDate = `${ym}-${String(day).padStart(2, '0')}`;
            if (today < dueDate) continue;
            if (cf.autoSince && dueDate < String(cf.autoSince).slice(0, 10)) continue;
            const docId = `auto_${cf.id}_${ym}`;
            if (attempted.has(docId) || transactions.some(t => t.id === docId)) continue;
            attempted.add(docId);
            const ref = db.collection('transactions').doc(docId);
            db.runTransaction(async trx => {
                const snap = await trx.get(ref);
                if (snap.exists) return false;
                trx.set(ref, {
                    userId: currentUser.uid,
                    type: cf.autoLaunch === 'income' ? 'income' : 'expense',
                    date: dueDate,
                    time: nowHM(),
                    value: Math.round((Number(cf.value) || 0) * 100) / 100,
                    category: cf.autoLaunch === 'income' ? 'salario' : (CF_ICON_TO_CATEGORY[cf.category] || 'outros'),
                    description: String(cf.name || 'Conta fixa').substring(0, 100),
                    favorite: false,
                    createdAt: new Date().toISOString(),
                    deleted: false,
                    source: 'recorrente',
                    recurringId: cf.id
                });
                return true;
            }).then(created => {
                if (created) toast(`${cf.autoLaunch === 'income' ? 'Receita' : 'Conta'} lançada: ${String(cf.name).replace(/&amp;/g, '&')} (${money(cf.value)})`);
            }).catch(err => { attempted.delete(docId); console.warn('Recorrência não lançada:', err && err.code); });
        }
    }

    /* ------------------------------------------------------------------ */
    /* Lançamento rápido: repetir frequentes + sugerir categoria            */
    /* ------------------------------------------------------------------ */
    let freqCache = { n: -1, list: [], byWord: new Map() };
    function frequentTemplates() {
        const list = activeTxs();
        if (freqCache.n === list.length) return freqCache;
        const since = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
        const groups = new Map();
        const byWord = new Map();
        for (const t of list) {
            const key = norm(t.description);
            if (!key) continue;
            // índice palavra -> categoria (para sugestão)
            const first = key.split(' ')[0];
            if (first.length >= 3) {
                const m = byWord.get(first) || {};
                m[t.category] = (m[t.category] || 0) + 1;
                byWord.set(first, m);
            }
            if (t.date < since) continue;
            const k = t.type + '|' + key + '|' + t.category;
            const g = groups.get(k) || { count: 0, last: null };
            g.count++;
            if (!g.last || t.date > g.last.date) g.last = t;
            groups.set(k, g);
        }
        const tpl = [...groups.values()].filter(g => g.count >= 2).sort((a, b) => b.count - a.count).slice(0, 8).map(g => g.last);
        freqCache = { n: list.length, list: tpl, byWord };
        return freqCache;
    }

    function renderQuickChips() {
        const desc = $('transactionDescription');
        if (!desc) return;
        let box = $('vaQuickChips');
        if (!box) {
            const row = desc.closest('.new-tx-field') || desc.closest('.form-row-styled') || desc.parentElement;
            row.insertAdjacentHTML('afterend', `<div class="va-chips-wrap" id="vaQuickChipsWrap">
                <div class="form-row-label">REPETIR</div><div class="va-chips" id="vaQuickChips"></div></div>`);
            box = $('vaQuickChips');
            box.addEventListener('click', e => {
                const b = e.target.closest('[data-tx]');
                if (!b) return;
                const t = activeTxs().find(x => x.id === b.dataset.tx);
                if (!t) return;
                $('transactionDescription').value = String(t.description || '').replace(/&amp;/g, '&');
                $('transactionCategory').value = t.category;
                $('transactionValue').value = Number(t.value).toFixed(2);
                if (navigator.vibrate) { try { navigator.vibrate(6); } catch (_) {} }
                $('transactionValue').focus();
                $('transactionValue').select && $('transactionValue').select();
                toast(`Preenchido. Toque em ${t.type === 'income' ? 'Receita' : 'Despesa'} para salvar.`, null, null, 3000);
            });
            desc.addEventListener('input', suggestCategory);
        }
        const { list } = frequentTemplates();
        $('vaQuickChipsWrap').hidden = !list.length;
        box.innerHTML = list.map(t => `<button type="button" class="va-chip ${t.type}" data-tx="${esc(t.id)}">
            <span>${t.description}</span><small>${money(t.value)}</small></button>`).join('');
    }

    let suggestTimer = null;
    function suggestCategory() {
        clearTimeout(suggestTimer);
        suggestTimer = setTimeout(() => {
            const sel = $('transactionCategory');
            if (!sel || (sel.value && !sel.dataset.vaAuto)) return;
            const first = norm($('transactionDescription').value).split(' ')[0];
            if (!first || first.length < 3) return;
            const m = frequentTemplates().byWord.get(first);
            if (!m) return;
            const best = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
            if (best && ALL_CATEGORIES.includes(best[0])) {
                sel.value = best[0];
                sel.dataset.vaAuto = '1';
                sel.classList.add('va-suggested');
                setTimeout(() => sel.classList.remove('va-suggested'), 900);
            }
        }, 250);
    }
    document.addEventListener('change', e => { if (e.target && e.target.id === 'transactionCategory') delete e.target.dataset.vaAuto; });

    /* ------------------------------------------------------------------ */
    /* Importar extrato (OFX / CSV)                                         */
    /* ------------------------------------------------------------------ */
    function parseAmount(s) {
        s = String(s || '').trim().replace(/[R$\s]/g, '');
        if (!s) return NaN;
        const neg = /^\(.*\)$/.test(s) || /-$/.test(s);
        s = s.replace(/[()]/g, '').replace(/-$/, '');
        if (s.includes(',') && s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
        else s = s.replace(/,/g, '');
        const v = parseFloat(s);
        return neg ? -Math.abs(v) : v;
    }
    function parseDate(s) {
        s = String(s || '').trim();
        let m = s.match(/^(\d{4})(\d{2})(\d{2})/);           // OFX 20261207...
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/); // 07/12/2026
        if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
        return '';
    }
    function parseOFX(text) {
        const out = [];
        const blocks = text.split(/<STMTTRN>/i).slice(1);
        const tag = (b, t) => { const m = b.match(new RegExp('<' + t + '>([^<\\r\\n]*)', 'i')); return m ? m[1].trim() : ''; };
        for (const b of blocks) {
            const value = parseAmount(tag(b, 'TRNAMT').replace(',', '.'));
            const date = parseDate(tag(b, 'DTPOSTED'));
            const desc = tag(b, 'MEMO') || tag(b, 'NAME') || 'Lançamento importado';
            if (!date || !isFinite(value) || !value) continue;
            out.push({ date, value, desc, ref: tag(b, 'FITID') });
        }
        return out;
    }
    function splitCSVLine(line, sep) {
        const out = []; let cur = '', q = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
            else if (ch === sep && !q) { out.push(cur); cur = ''; }
            else cur += ch;
        }
        out.push(cur);
        return out.map(s => s.trim());
    }
    function parseCSV(text) {
        const lines = text.split(/\r?\n/).filter(l => l.trim());
        if (lines.length < 2) return [];
        const sep = [';', ',', '\t'].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
        const head = splitCSVLine(lines[0], sep).map(norm);
        const find = re => head.findIndex(h => re.test(h));
        let iDate = find(/^data|date|dt /), iDesc = find(/descri|hist|memo|lancamento|estabelecimento|title|nome/),
            iVal = find(/^valor|amount|quantia|montante|value/);
        const iCred = find(/credito|entrada/), iDeb = find(/debito|saida/);
        const hasHeader = iDate >= 0 || iVal >= 0 || iDesc >= 0;
        const rows = lines.slice(hasHeader ? 1 : 0).map(l => splitCSVLine(l, sep));
        if (!hasHeader || iDate < 0) {   // detecta colunas pelo conteúdo da primeira linha
            const r = rows[0] || [];
            iDate = r.findIndex(c => parseDate(c));
            iVal = r.findIndex((c, i) => i !== iDate && /^[-(R$\s\d.,)]+$/.test(c) && isFinite(parseAmount(c)));
            iDesc = r.findIndex((c, i) => i !== iDate && i !== iVal && /[a-z]/i.test(c));
        }
        const out = [];
        for (const r of rows) {
            const date = parseDate(r[iDate]);
            let value = iVal >= 0 ? parseAmount(r[iVal]) : NaN;
            if (!isFinite(value) && (iCred >= 0 || iDeb >= 0)) {
                const c = parseAmount(r[iCred]), d = parseAmount(r[iDeb]);
                value = (isFinite(c) ? Math.abs(c) : 0) - (isFinite(d) ? Math.abs(d) : 0);
            }
            if (!date || !isFinite(value) || !value) continue;
            out.push({ date, value, desc: (r[iDesc] || 'Lançamento importado').replace(/\s+/g, ' '), ref: '' });
        }
        return out;
    }
    function guessCategory(desc, type) {
        const first = norm(desc).split(' ')[0];
        const m = frequentTemplates().byWord.get(first);
        if (m) {
            const best = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
            if (best) return best[0];
        }
        const d = norm(desc);
        if (type === 'income') return /salario|pagamento|folha/.test(d) ? 'salario' : 'outros';
        if (/mercado|supermerc|atacad|assai|carrefour/.test(d)) return 'mercado';
        if (/posto|combust|shell|ipiranga|petrobras/.test(d)) return 'combustivel';
        if (/uber|99|onibus|metro|estacion/.test(d)) return 'transporte';
        if (/farmac|drogaria|hospital|clinica|medic/.test(d)) return 'saude';
        if (/ifood|restaur|lanch|padaria|bar /.test(d)) return 'alimentacao';
        if (/netflix|spotify|cinema|steam/.test(d)) return 'lazer';
        if (/aluguel|condominio|energia|luz|agua|internet/.test(d)) return 'moradia';
        return 'outros';
    }
    async function hashId(s) {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
        return 'imp_' + [...new Uint8Array(buf)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    let importRows = [];
    window.vaOpenImport = function () {
        let input = $('vaImportInput');
        if (!input) {
            input = document.createElement('input');
            input.type = 'file';
            input.id = 'vaImportInput';
            input.accept = '.ofx,.csv,.txt,text/csv,application/x-ofx';
            input.hidden = true;
            document.body.appendChild(input);
            input.addEventListener('change', async () => {
                const file = input.files[0];
                input.value = '';
                if (!file) return;
                let text = await file.text();
                if (/�/.test(text)) text = new TextDecoder('windows-1252').decode(await file.arrayBuffer());
                const rows = /<OFX>|<STMTTRN>/i.test(text) ? parseOFX(text) : parseCSV(text);
                if (!rows.length) { showNotification('Não encontrei lançamentos nesse arquivo', 'error'); return; }
                await showImportPreview(rows);
            });
        }
        if (!currentUser) { showNotification('Faça login para importar', 'error'); return; }
        input.click();
    };

    async function showImportPreview(rows) {
        const existing = activeTxs();
        const allIds = new Set(transactions.map(t => t.id));
        importRows = [];
        for (const r of rows) {
            const type = r.value < 0 ? 'expense' : 'income';
            const value = Math.round(Math.abs(r.value) * 100) / 100;
            const id = await hashId(`${currentUser.uid}|${r.ref || ''}|${r.date}|${r.value}|${norm(r.desc)}`);
            const dup = allIds.has(id) || existing.some(t => t.date === r.date && Math.abs((Number(t.value) || 0) - value) < 0.01 && t.type === type);
            importRows.push({ id, type, value, date: r.date, desc: r.desc.substring(0, 100), category: guessCategory(r.desc, type), dup });
        }
        importRows.sort((a, b) => b.date.localeCompare(a.date));
        if (!$('vaImportModal')) {
            document.body.insertAdjacentHTML('beforeend', `
            <div class="modal-overlay" id="vaImportModal">
              <div class="modal va-sheet va-import">
                <div class="modal-header"><h3 class="modal-title">Importar extrato</h3>
                  <button class="modal-close" aria-label="Fechar" onclick="closeModal('vaImportModal')">&times;</button></div>
                <p class="va-hint" id="vaImportSummary"></p>
                <div class="va-import-list" id="vaImportList"></div>
                <div class="btn-group">
                  <button type="button" class="btn btn-primary" id="vaImportGo">Importar</button>
                  <button type="button" class="btn btn-secondary" onclick="closeModal('vaImportModal')">Cancelar</button>
                </div>
              </div>
            </div>`);
            $('vaImportList').addEventListener('change', e => {
                const i = Number(e.target.dataset.i);
                if (e.target.type === 'checkbox') importRows[i].skip = !e.target.checked;
                if (e.target.tagName === 'SELECT') importRows[i].category = e.target.value;
                updateImportSummary();
            });
            $('vaImportGo').onclick = doImport;
        }
        const opts = ALL_CATEGORIES.map(c => `<option value="${c}">${getCategoryLabel(c)}</option>`).join('');
        importRows.forEach(r => { r.skip = r.dup; });
        $('vaImportList').innerHTML = importRows.map((r, i) => `
            <div class="va-import-row ${r.dup ? 'dup' : ''}">
              <label class="va-import-check"><input type="checkbox" data-i="${i}" ${r.dup ? '' : 'checked'}
                aria-label="Importar ${esc(r.desc)}"></label>
              <div class="va-import-main">
                <div class="va-import-top"><span>${esc(r.desc)}</span>
                  <strong class="${r.type}">${r.type === 'income' ? '+' : '−'}${money(r.value)}</strong></div>
                <div class="va-import-sub">${r.date.split('-').reverse().join('/')}${r.dup ? ' · <em>já existe</em>' : ''}
                  <select data-i="${i}" class="va-import-cat" aria-label="Categoria">${opts.replace(`value="${r.category}"`, `value="${r.category}" selected`)}</select></div>
              </div>
            </div>`).join('');
        updateImportSummary();
        showModal('vaImportModal');
    }
    function updateImportSummary() {
        const sel = importRows.filter(r => !r.skip);
        const dups = importRows.filter(r => r.dup).length;
        $('vaImportSummary').textContent = `${importRows.length} lançamentos no arquivo · ${sel.length} selecionados` +
            (dups ? ` · ${dups} parecem já existir (desmarcados)` : '');
        $('vaImportGo').textContent = sel.length ? `Importar ${sel.length}` : 'Nada para importar';
        $('vaImportGo').disabled = !sel.length;
    }
    async function doImport() {
        const sel = importRows.filter(r => !r.skip);
        if (!sel.length || !currentUser) return;
        $('vaImportGo').disabled = true;
        $('vaImportGo').textContent = 'Importando…';
        const now = new Date().toISOString();
        try {
            for (let i = 0; i < sel.length; i += 400) {
                const batch = db.batch();
                for (const r of sel.slice(i, i + 400)) {
                    batch.set(db.collection('transactions').doc(r.id), {
                        userId: currentUser.uid, type: r.type, date: r.date, time: '12:00', value: r.value,
                        category: r.category, description: esc(r.desc).substring(0, 100), favorite: false,
                        createdAt: now, deleted: false, source: 'importacao'
                    });
                }
                await batch.commit();
            }
            closeModal('vaImportModal');
            toast(`${sel.length} lançamentos importados`);
        } catch (err) {
            console.error('Falha na importação:', err);
            showNotification('Falha ao importar. Nada foi duplicado; tente de novo.', 'error');
            updateImportSummary();
        }
    }

    function ensureImportCard() {
        const backup = $('backup');
        if (!backup || $('vaImportCard')) return;
        const host = backup.querySelector('.card, section, div') || backup;
        host.insertAdjacentHTML('beforebegin', `
            <div class="card va-import-card" id="vaImportCard">
              <h3>Importar extrato do banco</h3>
              <p class="va-hint">Arquivo OFX ou CSV exportado pelo app do banco. Você revisa antes de salvar, e o que já existe fica de fora.</p>
              <button type="button" class="va-btn" onclick="vaOpenImport()">Escolher arquivo</button>
            </div>`);
    }

    /* ------------------------------------------------------------------ */
    /* Cabeçalho: sem "R$ 0,00" quando o saldo nunca foi informado         */
    /* ------------------------------------------------------------------ */
    function patchHeaderBalance() {
        const orig = window.updateHeaderBalance;
        if (typeof orig !== 'function' || orig._va) return;
        const wrapped = function () {
            const r = orig.apply(this, arguments);
            const el = $('headerBalanceAmount');
            const hasBalance = (typeof cfBalanceSavedAt !== 'undefined' && cfBalanceSavedAt) || (typeof cfBalance !== 'undefined' && cfBalance);
            if (el && currentUser && !hasBalance) {
                el.textContent = 'Informar saldo';
                el.classList.add('va-balance-empty');
                el.onclick = () => { showTab('contas-fixas'); setTimeout(() => { try { cfToggleBalanceEdit(); } catch (_) {} }, 250); };
            } else if (el) {
                el.classList.remove('va-balance-empty');
                el.onclick = null;
            }
            return r;
        };
        wrapped._va = true;
        window.updateHeaderBalance = wrapped;
    }

    /* ------------------------------------------------------------------ */
    /* Atalhos do ícone (manifest shortcuts) e compartilhamento            */
    /* ------------------------------------------------------------------ */
    function handleShortcut() {
        const url = new URL(location.href);
        const acao = url.searchParams.get('acao');
        if (!acao) return;
        url.searchParams.delete('acao');
        history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
        const run = () => {
            if (acao === 'despesa' || acao === 'receita') { showTab('new-transaction'); setTimeout(() => $('transactionValue') && $('transactionValue').focus(), 300); }
            else if (acao === 'recibo' && typeof openReceiptPicker === 'function') openReceiptPicker();
            else if (acao === 'voz' && typeof openVoiceTransactionModal === 'function') openVoiceTransactionModal();
        };
        const wait = setInterval(() => { if (currentUser) { clearInterval(wait); run(); } }, 200);
        setTimeout(() => clearInterval(wait), 15000);
    }

    /* ------------------------------------------------------------------ */
    /* Aviso de nova versão                                                */
    /* ------------------------------------------------------------------ */
    function watchUpdates() {
        if (!('serviceWorker' in navigator)) return;
        const hadController = !!navigator.serviceWorker.controller;
        let shown = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!hadController || shown) return;
            shown = true;
            toast('Nova versão do app disponível', 'Atualizar', () => location.reload(), 30000);
        });
        // Procura atualização ao voltar para o app
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
        });
    }

    /* ------------------------------------------------------------------ */
    /* Integração com o ciclo de atualização do app                         */
    /* ------------------------------------------------------------------ */
    function afterDataChange() {
        renderDashboardExtras();
        checkBudgetAlerts();
        scheduleRecurring();
        if ($('new-transaction') && $('new-transaction').classList.contains('active')) renderQuickChips();
    }

    function hook(name, after) {
        const orig = window[name];
        if (typeof orig !== 'function' || orig._vaHook) return;
        const wrapped = function () { const r = orig.apply(this, arguments); try { after.apply(this, arguments); } catch (e) { console.warn(e); } return r; };
        wrapped._vaHook = true;
        Object.keys(orig).forEach(k => { wrapped[k] = orig[k]; });
        window[name] = wrapped;
    }

    let lastUid = null;
    function init() {
        ensureAutoField();
        ensureImportCard();
        patchHeaderBalance();
        hook('updateAllViews', afterDataChange);
        hook('cfUpdateViews', () => { scheduleRecurring(); renderDashboardExtras(); });
        hook('showTab', tab => { if (tab === 'new-transaction') renderQuickChips(); if (tab === 'dashboard') renderDashboardExtras(); });
        hook('setDashboardFilterMode', renderDashboardExtras);
        hook('shiftDashboardMonth', renderDashboardExtras);
        hook('showAddContaFixaModal', () => vaSetAutoLaunch(''));
        hook('editContaFixa', id => { const cf = contasFixas.find(c => c.id === id); vaSetAutoLaunch(cf && cf.autoLaunch); });
        auth.onAuthStateChanged(user => {
            const uid = user ? user.uid : null;
            if (uid === lastUid) return;
            lastUid = uid;
            lastTxCount = -1;
            attempted.clear();
            listenSettings(user);
        });
        // o painel muda de mês por outros caminhos (popover): observa a variável
        let lastYM = null, lastMode = null;
        setInterval(() => {
            if (window.dashSelectedYearMonth !== lastYM || window.dashFilterMode !== lastMode) {
                lastYM = window.dashSelectedYearMonth; lastMode = window.dashFilterMode;
                renderDashboardExtras();
            }
        }, 700);
        window.addEventListener('online', scheduleRecurring);
        handleShortcut();
        watchUpdates();
        // Os dados podem ter chegado antes deste módulo: aplica tudo uma vez agora.
        try { window.updateHeaderBalance(); } catch (_) {}
        renderDashboardExtras();
        scheduleRecurring();
        if ($('new-transaction') && $('new-transaction').classList.contains('active')) renderQuickChips();
    }

    // Depois dos hooks do painel (que rodam em DOMContentLoaded/load)
    if (document.readyState === 'complete') setTimeout(init, 0);
    else window.addEventListener('load', () => setTimeout(init, 0));
})();
