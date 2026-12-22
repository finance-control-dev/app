/* ============================================================================
 * Vou anotar — IA, cartões de crédito, carteira compartilhada e exclusão de conta
 * Depende de app.js (db, auth, currentUser, firebaseConfig, googleProvider, …)
 * e de features.js (vaToast).
 * ========================================================================== */
(function () {
    'use strict';

    // Carteira compartilhada só aparece depois que as regras novas do Firestore estiverem publicadas.
    const SHARED_WALLETS_ENABLED = false;

    const AI_MODEL = 'gemini-3.5-flash-lite';
    const CATEGORIES = ['alimentacao', 'mercado', 'combustivel', 'manutencao_veiculo', 'transporte', 'moradia',
        'saude', 'educacao', 'lazer', 'salario', 'freelance', 'investimentos', 'outros'];

    const $ = id => document.getElementById(id);
    const esc = s => escapeHtml(s == null ? '' : String(s));
    const money = v => formatCurrency(v);
    const toast = (...a) => (window.vaToast ? window.vaToast(...a) : showNotification(a[0], 'success'));
    const todayISO = () => getTodayInBrasiliaISO();
    const pad = n => String(n).padStart(2, '0');
    const fmtDate = iso => iso ? iso.split('-').reverse().join('/') : '';
    const rid = (n = 12) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    function addMonths(ym, k) { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + k, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
    function lastDayOf(ym) { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); }
    function monthLabel(ym) { const [y, m] = ym.split('-').map(Number); const s = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }); return s.charAt(0).toUpperCase() + s.slice(1); }

    /* ------------------------------------------------------------------ */
    /* IA (Firebase AI Logic — só para usuários logados, sem chave no app)   */
    /* ------------------------------------------------------------------ */
    async function aiCall(model, parts, timeoutMs, schema) {
        const token = await auth.currentUser.getIdToken();
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs || 20000);
        try {
            const generationConfig = { responseMimeType: 'application/json', temperature: 0 };
            if (schema) generationConfig.responseSchema = schema;
            const res = await fetch(`https://firebasevertexai.googleapis.com/v1beta/projects/${firebaseConfig.projectId}/models/${model}:generateContent`, {
                method: 'POST',
                signal: ctrl.signal,
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': firebaseConfig.apiKey, 'Authorization': 'Firebase ' + token },
                body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig })
            });
            if (!res.ok) { const e = new Error('IA respondeu ' + res.status); e.status = res.status; throw e; }
            const data = await res.json();
            const text = data.candidates && data.candidates[0] && data.candidates[0].content.parts.map(p => p.text || '').join('');
            if (!text) throw new Error('IA sem resposta');
            const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
            return Array.isArray(parsed) ? parsed[0] : parsed;
        } finally {
            clearTimeout(timer);
        }
    }
    // models: o primeiro é o preferido; se falhar (modelo indisponível, cota, erro), tenta o seguinte.
    async function aiGenerate(parts, timeoutMs, opts) {
        if (!auth.currentUser) throw new Error('sem login');
        const models = (opts && opts.models) || [AI_MODEL];
        let lastErr;
        for (const m of models) {
            try { return await aiCall(m, parts, timeoutMs, opts && opts.schema); }
            catch (e) { lastErr = e; console.warn('IA', m, 'falhou:', e && e.message); }
        }
        throw lastErr;
    }
    const cleanCat = c => (CATEGORIES.includes(c) ? c : 'outros');
    const cleanDate = d => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : '');

    window.vaAIVoice = async function (text) {
        const today = todayISO();
        const r = await aiGenerate([{ text:
`Você extrai um lançamento financeiro de uma frase falada em português do Brasil.
Hoje é ${today}. Frase: "${text.replace(/"/g, "'")}"
Responda só um objeto JSON: {"type":"income"|"expense","value":número positivo,"category":um de ${JSON.stringify(CATEGORIES)},"description":"curta, até 50 caracteres, sem o valor","date":"AAAA-MM-DD"}.
"ontem", "anteontem" e dias da semana são relativos a hoje. Sem data na frase, use hoje.` }], 15000);
        const value = Math.abs(parseFloat(r && r.value)) || 0;
        if (!value) return null;
        return {
            type: r.type === 'income' ? 'income' : 'expense', value: Math.round(value * 100) / 100,
            category: cleanCat(r.category), description: String(r.description || 'Lançamento por voz').slice(0, 60),
            date: cleanDate(r.date) || today, confidence: 0.95
        };
    };

    function blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result).split(',')[1]);
            fr.onerror = reject;
            fr.readAsDataURL(blob);
        });
    }

    const RECEIPT_MODELS = ['gemini-3.5-flash', AI_MODEL];
    const RECEIPT_SCHEMA = {
        type: 'OBJECT',
        properties: {
            tipo_documento: { type: 'STRING', enum: ['pix', 'transferencia', 'boleto', 'cupom_fiscal', 'nota_fiscal', 'cartao', 'fatura', 'recibo', 'outro'] },
            valor: { type: 'NUMBER' },
            valor_texto: { type: 'STRING' },
            data: { type: 'STRING' },
            hora: { type: 'STRING' },
            pagador: { type: 'STRING' },
            recebedor: { type: 'STRING' },
            estabelecimento: { type: 'STRING' },
            banco: { type: 'STRING' },
            forma_pagamento: { type: 'STRING' },
            parcelas: { type: 'INTEGER' },
            tipo: { type: 'STRING', enum: ['expense', 'income'] },
            categoria: { type: 'STRING', enum: CATEGORIES },
            descricao: { type: 'STRING' },
            confianca: { type: 'STRING', enum: ['alta', 'media', 'baixa'] },
            observacao: { type: 'STRING' }
        },
        required: ['tipo_documento', 'valor', 'valor_texto', 'data', 'tipo', 'categoria', 'descricao', 'confianca']
    };

    function parseBRNumber(s) {
        s = String(s || '').replace(/[^\d,.-]/g, '');
        if (!s) return NaN;
        if (s.includes(',') && s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
        else s = s.replace(/,/g, '');
        return parseFloat(s);
    }
    function normDateAny(d) {
        d = String(d || '').trim();
        let m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        m = d.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
        if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${pad(m[2])}-${pad(m[1])}`; }
        return '';
    }
    function validISO(iso) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
        const [y, m, d] = iso.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
    }
    const diffDays = (a, b) => Math.round((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 86400000);
    const LEVELS = ['baixa', 'media', 'alta'];
    const lower = (c, to) => LEVELS[Math.min(LEVELS.indexOf(c), LEVELS.indexOf(to))];

    window.vaAIReceipt = async function (blob, ocrText) {
        if (!blob || blob.size > 6 * 1024 * 1024) return null;
        const mime = blob.type === 'application/pdf' ? 'application/pdf' : (blob.type || 'image/jpeg');
        const data = await blobToBase64(blob);
        const today = todayISO();
        const userName = (auth.currentUser && auth.currentUser.displayName) || '';
        const prompt =
`Você é um leitor de comprovantes financeiros brasileiros extremamente preciso. Leia a imagem/PDF com atenção, linha por linha, antes de responder.
Hoje é ${today}.${userName ? ` O dono do app (o usuário) se chama "${userName}".` : ''}

REGRAS
1. valor = o valor efetivamente pago ou recebido nesta operação, em reais.
   - Cupom/nota fiscal: use "TOTAL", "VALOR A PAGAR" ou "VALOR PAGO" (já com descontos). Nunca use subtotal, valor de um item, tributos (Lei 12.741), troco nem "valor recebido em dinheiro".
   - Boleto pago: use "valor pago"/"valor cobrado" (com juros/multa/desconto), não o "valor do documento" se forem diferentes.
   - Pix/transferência: o valor da transferência. Nunca use saldo, limite, tarifa isolada, código, CPF, agência, conta ou número de autenticação.
   - Atenção ao formato brasileiro: "1.234,56" = 1234.56. Confira os centavos.
   - valor_texto = o trecho exatamente como aparece no documento (ex.: "R$ 1.234,56").
2. data = data em que o pagamento/transação aconteceu, no formato AAAA-MM-DD. Datas brasileiras são DD/MM/AAAA. Prefira a data de pagamento/efetivação; não use vencimento, emissão do boleto, validade nem data de nascimento. Se só houver mês por extenso (ex.: "14 dez 2026"), converta. Se não houver data, devolva "".
3. hora = HH:MM da transação, ou "".
4. tipo: "expense" se o usuário pagou/comprou/enviou; "income" se o usuário recebeu (ex.: "Pix recebido", "você recebeu", o usuário aparece como recebedor/favorecido/destino). Na dúvida, "expense".
5. descricao = nome curto e legível da outra parte: para despesa, o recebedor/estabelecimento (prefira o nome fantasia ao razão social, sem "LTDA", "ME", "EIRELI", CNPJ ou CPF); para receita, quem pagou. Até 40 caracteres, sem o valor. Capitalize normalmente (não tudo em maiúsculas).
6. categoria, pelo recebedor/itens: posto/combustível → combustivel; supermercado/atacado/hortifruti/padaria de compras → mercado; restaurante/lanchonete/iFood/bar/café → alimentacao; Uber/99/ônibus/metrô/pedágio/estacionamento → transporte; oficina/peças/pneus/lavagem → manutencao_veiculo; aluguel/condomínio/luz/água/gás/internet/telefone → moradia; farmácia/clínica/médico/plano de saúde → saude; escola/curso/livros → educacao; cinema/streaming/viagem/jogos → lazer; salário/pagamento de empresa recebido → salario; serviço prestado recebido → freelance; corretora/aplicação → investimentos; senão → outros.
7. confianca = "alta" só se valor e data estão nítidos e sem ambiguidade; "media" se algo ficou incerto; "baixa" se a imagem está ilegível ou cortada.
8. Não invente: o que não estiver no documento fica "" (texto) ou 0 (número). observacao = algo que o usuário deve conferir (ex.: "imagem cortada", "dois valores possíveis"), ou "".`;
        const parts = [{ inlineData: { mimeType: mime, data } }, { text: prompt }];
        if (ocrText) parts.push({ text: `Texto extraído do documento (use para confirmar números; a imagem prevalece se houver conflito):\n${String(ocrText).slice(0, 6000)}` });
        const r = await aiGenerate(parts, 35000, { models: RECEIPT_MODELS, schema: RECEIPT_SCHEMA });
        if (!r) return null;

        let valor = Math.abs(Number(r.valor)) || 0;
        const fromText = Math.abs(parseBRNumber(r.valor_texto));
        let conf = LEVELS.includes(r.confianca) ? r.confianca : 'media';
        const notes = [];
        // Se o trecho lido diverge do número, confia no trecho (erro comum de vírgula/ponto).
        if (fromText > 0 && Math.abs(fromText - valor) > 0.009) { valor = fromText; conf = lower(conf, 'media'); }
        if (!valor) return null;
        // Confere com o texto do PDF, quando existe.
        if (ocrText) {
            const brl = valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            const flat = String(ocrText).replace(/\s+/g, '');
            if (!flat.includes(brl) && !flat.includes(valor.toFixed(2))) { conf = lower(conf, 'media'); notes.push('confira o valor'); }
        }

        let date = normDateAny(r.data);
        if (date && !validISO(date)) date = '';
        if (date) {
            const d = diffDays(date, today);
            if (d > 1) {
                // Provável troca dia/mês ou ano errado; tenta corrigir.
                const [y, m, dd] = date.split('-');
                const swapped = `${y}-${dd}-${m}`;
                if (validISO(swapped) && diffDays(swapped, today) <= 1 && diffDays(swapped, today) > -400) date = swapped;
                else notes.push('data no futuro');
                conf = lower(conf, 'media');
            } else if (d < -730) { notes.push('data muito antiga'); conf = lower(conf, 'media'); }
        } else conf = lower(conf, 'media');

        const hora = String(r.hora || '').match(/^(\d{1,2}):(\d{2})/);
        let desc = String(r.descricao || r.estabelecimento || (r.tipo === 'income' ? r.pagador : r.recebedor) || '')
            .replace(/\b(ltda|eireli|me|epp|s\/?a)\b\.?/gi, '').replace(/\s{2,}/g, ' ').trim();
        if (desc && desc === desc.toUpperCase()) desc = desc.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
        if (r.observacao) notes.push(String(r.observacao).slice(0, 120));

        return {
            valor: Math.round(valor * 100) / 100,
            data: date || today,
            dataConfidence: date ? 'alta' : 'baixa',
            time: hora ? `${pad(hora[1])}:${hora[2]}` : null,
            type: r.tipo === 'income' ? 'income' : 'expense',
            category: cleanCat(r.categoria),
            description: desc.slice(0, 80),
            confianca_extracao: conf,
            docType: r.tipo_documento || '',
            payer: r.pagador || '', payee: r.recebedor || '', bank: r.banco || '',
            method: r.forma_pagamento || '', installments: Number(r.parcelas) > 1 ? Number(r.parcelas) : 0,
            notes,
            viaAI: true
        };
    };

    /* ------------------------------------------------------------------ */
    /* Configurações (cartões e faturas pagas ficam em userSettings)        */
    /* ------------------------------------------------------------------ */
    let cards = {};
    let paidInvoices = {};
    let settingsUnsub = null;
    function listenSettings(user) {
        if (settingsUnsub) { settingsUnsub(); settingsUnsub = null; }
        cards = {}; paidInvoices = {};
        if (!user) return;
        settingsUnsub = db.collection('userSettings').doc(user.uid).onSnapshot(doc => {
            const d = doc.exists ? doc.data() : {};
            cards = (d && d.cards) || {};
            paidInvoices = (d && d.paidInvoices) || {};
            renderPaymentPicker();
            if ($('cartoes') && $('cartoes').classList.contains('active')) renderCards();
        }, err => console.warn('Cartões indisponíveis:', err && err.code));
    }
    function saveSettingsField(field, value) {
        return db.collection('userSettings').doc(currentUser.uid)
            .set({ userId: currentUser.uid, [field]: value, updatedAt: new Date().toISOString() }, { mergeFields: ['userId', field, 'updatedAt'] });
    }
    const cardList = () => Object.entries(cards).map(([id, c]) => ({ id, ...c })).sort((a, b) => String(a.name).localeCompare(String(b.name)));

    /* ------------------------------------------------------------------ */
    /* Cartões: cálculo de fatura                                           */
    /* ------------------------------------------------------------------ */
    // Mês (AAAA-MM) da fatura em que a compra cai; k = parcela (0 = primeira)
    function invoiceMonth(card, purchaseDate, k) {
        const closing = Math.min(Math.max(Number(card.closingDay) || 1, 1), 28);
        const due = Math.min(Math.max(Number(card.dueDay) || 10, 1), 28);
        let closingYM = purchaseDate.slice(0, 7);
        if (Number(purchaseDate.slice(8, 10)) > closing) closingYM = addMonths(closingYM, 1);
        let dueYM = due > closing ? closingYM : addMonths(closingYM, 1);
        return addMonths(dueYM, k || 0);
    }
    function invoiceDueDate(card, ym) { return `${ym}-${pad(Math.min(Number(card.dueDay) || 10, lastDayOf(ym)))}`; }
    const cardTxs = id => getActiveTransactions().filter(t => t.cardId === id);
    function invoiceItems(card, ym) { return cardTxs(card.id).filter(t => (t.invoice || String(t.date).slice(0, 7)) === ym); }
    // Fatura "atual": a primeira não paga com vencimento a partir de hoje (ou a mais antiga em aberto)
    function currentInvoice(card) {
        const today = todayISO();
        const months = [...new Set(cardTxs(card.id).map(t => t.invoice || String(t.date).slice(0, 7)))].sort();
        const open = months.filter(m => !paidInvoices[`${card.id}_${m}`]);
        const overdue = open.find(m => invoiceDueDate(card, m) < today);
        if (overdue) return overdue;
        return open.find(m => invoiceDueDate(card, m) >= today) || invoiceMonth(card, today, 0);
    }

    /* Formulário de lançamento: forma de pagamento + parcelas (+ carteira) */
    function ensurePaymentPicker() {
        if ($('vaPayRow')) return;
        const anchor = $('vaQuickChipsWrap') || ($('transactionDescription') && ($('transactionDescription').closest('.new-tx-field') || $('transactionDescription').parentElement));
        if (!anchor) return;
        anchor.insertAdjacentHTML('afterend', `
            <div class="va-pay" id="vaPayRow">
              <label class="va-pay-field"><span class="form-row-label">PAGAMENTO</span>
                <select id="vaPaySelect" class="form-select"><option value="">À vista (dinheiro, Pix, débito)</option></select></label>
              <label class="va-pay-field va-pay-inst" id="vaInstField" hidden><span class="form-row-label">PARCELAS</span>
                <select id="vaInstSelect" class="form-select">${Array.from({ length: 24 }, (_, i) => `<option value="${i + 1}">${i + 1}x</option>`).join('')}</select></label>
            </div>
            <p class="va-hint va-pay-hint" id="vaPayHint" hidden></p>
            <label class="va-wallet-toggle" id="vaWalletToggle" hidden><input type="checkbox" id="vaWalletCheck"> <span id="vaWalletLabel">Lançar na carteira compartilhada</span></label>`);
        $('vaPaySelect').addEventListener('change', updatePayHint);
        $('vaInstSelect').addEventListener('change', updatePayHint);
        $('transactionValue') && $('transactionValue').addEventListener('input', updatePayHint);
    }
    function renderPaymentPicker() {
        ensurePaymentPicker();
        const sel = $('vaPaySelect');
        if (!sel) return;
        const cur = sel.value;
        const list = cardList();
        sel.innerHTML = `<option value="">À vista (dinheiro, Pix, débito)</option>` +
            list.map(c => `<option value="${esc(c.id)}">Cartão ${esc(c.name)}</option>`).join('');
        if (cur && cards[cur]) sel.value = cur;
        const isIncome = typeof currentTransactionType !== 'undefined' && currentTransactionType === 'income';
        $('vaPayRow').hidden = !list.length || isIncome;
        if (isIncome) sel.value = '';
        updatePayHint();
        const w = sharedWallet();
        $('vaWalletToggle').hidden = !w;
        if (w) $('vaWalletLabel').textContent = `Lançar na carteira "${plainText(w.name)}"`;
    }
    function updatePayHint() {
        const sel = $('vaPaySelect'), hint = $('vaPayHint');
        if (!sel || !hint) return;
        const card = cards[sel.value];
        $('vaInstField').hidden = !card;
        if (!card) { hint.hidden = true; return; }
        const n = Number($('vaInstSelect').value) || 1;
        const date = ($('transactionDate') && $('transactionDate').value) || todayISO();
        const ym = invoiceMonth(card, date, 0);
        const v = parseFloat($('transactionValue') && $('transactionValue').value) || 0;
        hint.hidden = false;
        hint.textContent = `Entra na fatura de ${monthLabel(ym).toLowerCase()} (vence ${fmtDate(invoiceDueDate(card, ym))})` +
            (n > 1 ? ` · ${n}x de ${money(v / n)}` : '');
    }

    // Intercepta o salvar: compra no cartão (com parcelas) ou lançamento na carteira compartilhada
    function hookAddTransaction() {
        const orig = window.addTransaction;
        if (typeof orig !== 'function' || orig._vaExtra) return;
        const wrapped = function (type) {
            const card = type === 'expense' && $('vaPaySelect') ? cards[$('vaPaySelect').value] : null;
            const wallet = $('vaWalletCheck') && $('vaWalletCheck').checked ? sharedWallet() : null;
            if (!card && !wallet) return orig.apply(this, arguments);
            return saveSpecialTransaction(type, card ? { id: $('vaPaySelect').value, ...card } : null, wallet);
        };
        wrapped._vaExtra = true;
        window.addTransaction = wrapped;
    }

    async function saveSpecialTransaction(type, card, wallet) {
        if (!currentUser) { showNotification('Faça login para salvar', 'error'); return; }
        const date = $('transactionDate').value;
        const total = parseFloat($('transactionValue').value);
        const category = $('transactionCategory').value;
        const desc = $('transactionDescription').value.trim();
        const fav = !!($('transactionFavorite') && $('transactionFavorite').checked);
        if (!date || !total || !category || !desc) { showNotification(t('fillAllFields'), 'error'); return; }
        if (!(total > 0) || !isFinite(total) || total > 999999.99) { showNotification('Valor inválido', 'error'); return; }
        const n = card ? Math.max(1, Math.min(24, Number($('vaInstSelect').value) || 1)) : 1;
        const cents = Math.round(total * 100);
        const base = Math.floor(cents / n);
        const now = new Date();
        const time = pad(now.getHours()) + ':' + pad(now.getMinutes());
        const purchaseId = rid(10);
        const batch = db.batch();
        for (let i = 0; i < n; i++) {
            const value = (i === n - 1 ? cents - base * (n - 1) : base) / 100;
            const doc = {
                userId: currentUser.uid, type, value, category, favorite: fav, time,
                description: plainText(desc).substring(0, 90) + (n > 1 ? ` (${i + 1}/${n})` : ''),
                createdAt: now.toISOString(), deleted: false
            };
            if (card) {
                const ym = invoiceMonth(card, date, i);
                Object.assign(doc, {
                    date: invoiceDueDate(card, ym), invoice: ym, purchaseDate: date, cardId: card.id,
                    cardName: String(card.name).slice(0, 40), purchaseId, installment: i + 1, installments: n, source: 'cartao'
                });
            } else {
                doc.date = date;
            }
            if (wallet) Object.assign(doc, { walletId: wallet.id, authorName: (currentUser.displayName || '').split(' ')[0] || 'Membro' });
            batch.set(db.collection('transactions').doc(), doc);
        }
        try {
            await semEsperarRede(batch.commit());
            clearTransactionForm();
            if ($('vaWalletCheck')) $('vaWalletCheck').checked = false;
            toast(card ? (n > 1 ? `Compra em ${n}x lançada no cartão ${plainText(card.name)}` : `Compra lançada no cartão ${plainText(card.name)}`) : 'Lançado na carteira compartilhada');
        } catch (err) {
            console.error('Erro ao salvar:', err);
            showNotification('Erro ao salvar lançamento', 'error');
        }
    }

    /* Tela de cartões */
    let viewInvoice = {};   // cardId -> AAAA-MM em exibição
    function renderCards() {
        const box = $('vaCardsList');
        if (!box) return;
        const list = cardList();
        if (!list.length) {
            box.innerHTML = `<div class="va-empty"><p>Cadastre seu cartão para ver a fatura de cada mês, o limite usado e lançar compras parceladas.</p>
                <button type="button" class="va-btn" onclick="vaEditCard()">Adicionar cartão</button></div>`;
            return;
        }
        const today = todayISO();
        box.innerHTML = list.map(card => {
            const ym = viewInvoice[card.id] || currentInvoice(card);
            const items = invoiceItems(card, ym).sort((a, b) => String(b.purchaseDate || b.date).localeCompare(String(a.purchaseDate || a.date)));
            const total = items.reduce((s, t) => s + (Number(t.value) || 0), 0);
            const due = invoiceDueDate(card, ym);
            const paid = !!paidInvoices[`${card.id}_${ym}`];
            const status = paid ? 'Paga' : due < today ? 'Vencida' : (ym === invoiceMonth(card, today, 0) ? 'Aberta' : (ym < invoiceMonth(card, today, 0) ? 'Fechada' : 'Futura'));
            const used = cardTxs(card.id).filter(t => !paidInvoices[`${card.id}_${t.invoice || String(t.date).slice(0, 7)}`]).reduce((s, t) => s + (Number(t.value) || 0), 0);
            const limit = Number(card.limit) || 0;
            const pct = limit ? Math.min(1, used / limit) : 0;
            return `<article class="va-card" style="--card-color:${esc(card.color || '#7C3AED')}">
              <header class="va-card-head">
                <div><h3>${esc(card.name)}</h3><small>Fecha dia ${card.closingDay} · vence dia ${card.dueDay}</small></div>
                <button type="button" class="va-icon-btn" aria-label="Editar cartão ${esc(card.name)}" onclick="vaEditCard('${esc(card.id)}')">✎</button>
              </header>
              ${limit ? `<div class="va-card-limit"><div class="va-bar"><i style="width:${(pct * 100).toFixed(1)}%"></i></div>
                <small>${money(used)} usados de ${money(limit)} · disponível ${money(Math.max(0, limit - used))}</small></div>` : ''}
              <div class="va-invoice-nav">
                <button type="button" class="va-icon-btn" aria-label="Fatura anterior" onclick="vaShiftInvoice('${esc(card.id)}',-1)">‹</button>
                <div class="va-invoice-title"><strong>Fatura de ${monthLabel(ym)}</strong><span class="va-status ${status.toLowerCase()}">${status}</span></div>
                <button type="button" class="va-icon-btn" aria-label="Próxima fatura" onclick="vaShiftInvoice('${esc(card.id)}',1)">›</button>
              </div>
              <div class="va-invoice-total"><span>${money(total)}</span><small>vence ${fmtDate(due)}</small></div>
              ${items.length ? `<div class="va-invoice-items">${items.map(t => `<div class="va-invoice-item">
                    <div><span>${esc(t.description)}</span><small>${fmtDate(t.purchaseDate || t.date)} · ${getCategoryLabel(t.category)}</small></div>
                    <strong>${money(t.value)}</strong></div>`).join('')}</div>` : '<p class="va-hint">Nenhuma compra nesta fatura.</p>'}
              ${items.length ? `<button type="button" class="va-btn va-btn-block" onclick="vaToggleInvoicePaid('${esc(card.id)}','${ym}')">${paid ? 'Desmarcar pagamento' : 'Marcar fatura como paga'}</button>` : ''}
            </article>`;
        }).join('') + `<button type="button" class="va-btn va-btn-block va-btn-ghost" onclick="vaEditCard()">+ Adicionar outro cartão</button>`;
    }
    window.vaShiftInvoice = (id, d) => {
        const card = { id, ...cards[id] };
        viewInvoice[id] = addMonths(viewInvoice[id] || currentInvoice(card), d);
        renderCards();
    };
    window.vaToggleInvoicePaid = (id, ym) => {
        const key = `${id}_${ym}`;
        const next = { ...paidInvoices };
        if (next[key]) delete next[key]; else next[key] = new Date().toISOString();
        saveSettingsField('paidInvoices', next)
            .then(() => toast(next[key] ? 'Fatura marcada como paga' : 'Pagamento desmarcado'))
            .catch(() => showNotification('Não foi possível salvar', 'error'));
    };

    window.vaEditCard = function (id) {
        const c = id ? cards[id] : null;
        if (!$('vaCardModal')) {
            document.body.insertAdjacentHTML('beforeend', `
            <div class="modal-overlay" id="vaCardModal">
              <div class="modal va-sheet">
                <div class="modal-header"><h3 class="modal-title" id="vaCardTitle">Cartão</h3>
                  <button class="modal-close" aria-label="Fechar" onclick="closeModal('vaCardModal')">&times;</button></div>
                <div class="form-group"><label class="form-label" for="vaCardName">NOME</label>
                  <input id="vaCardName" class="form-input" maxlength="30" placeholder="Ex.: Nubank, Inter"></div>
                <div class="va-two">
                  <div class="form-group"><label class="form-label" for="vaCardClosing">FECHA DIA</label>
                    <input id="vaCardClosing" class="form-input" type="number" inputmode="numeric" min="1" max="28"></div>
                  <div class="form-group"><label class="form-label" for="vaCardDue">VENCE DIA</label>
                    <input id="vaCardDue" class="form-input" type="number" inputmode="numeric" min="1" max="28"></div>
                </div>
                <div class="form-group"><label class="form-label" for="vaCardLimit">LIMITE (opcional)</label>
                  <input id="vaCardLimit" class="form-input" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0,00"></div>
                <div class="form-group"><span class="form-label">COR</span><div class="va-colors" id="vaCardColors"></div></div>
                <div class="btn-group">
                  <button type="button" class="btn btn-primary" id="vaCardSave">Salvar</button>
                  <button type="button" class="btn btn-secondary" id="vaCardDelete">Remover</button>
                </div>
              </div>
            </div>`);
        }
        const colors = ['#7C3AED', '#0EA5E9', '#F97316', '#10B981', '#EF4444', '#111827'];
        let color = (c && c.color) || colors[0];
        $('vaCardTitle').textContent = c ? 'Editar cartão' : 'Novo cartão';
        $('vaCardName').value = c ? plainText(c.name) : '';
        $('vaCardClosing').value = c ? c.closingDay : 3;
        $('vaCardDue').value = c ? c.dueDay : 10;
        $('vaCardLimit').value = c && c.limit ? c.limit : '';
        const paintColors = () => { $('vaCardColors').innerHTML = colors.map(x => `<button type="button" class="va-color ${x === color ? 'on' : ''}" style="background:${x}" data-c="${x}" aria-label="Cor ${x}"></button>`).join(''); };
        paintColors();
        $('vaCardColors').onclick = e => { const b = e.target.closest('[data-c]'); if (b) { color = b.dataset.c; paintColors(); } };
        $('vaCardDelete').hidden = !c;
        $('vaCardDelete').onclick = () => {
            const next = { ...cards }; delete next[id];
            saveSettingsField('cards', next).then(() => {
                closeModal('vaCardModal');
                toast('Cartão removido. As compras continuam nos lançamentos.', 'Desfazer', () => saveSettingsField('cards', { ...next, [id]: c }));
            });
        };
        $('vaCardSave').onclick = () => {
            const name = $('vaCardName').value.trim();
            const closingDay = parseInt($('vaCardClosing').value, 10), dueDay = parseInt($('vaCardDue').value, 10);
            if (!name) return showNotification('Informe o nome do cartão', 'error');
            if (!(closingDay >= 1 && closingDay <= 28 && dueDay >= 1 && dueDay <= 28)) return showNotification('Dias entre 1 e 28', 'error');
            const limit = parseFloat($('vaCardLimit').value) || 0;
            const next = { ...cards, [id || 'c' + rid(8)]: { name: name.slice(0, 30), closingDay, dueDay, limit, color } };
            saveSettingsField('cards', next).then(() => { closeModal('vaCardModal'); toast('Cartão salvo'); })
                .catch(() => showNotification('Não foi possível salvar o cartão', 'error'));
        };
        showModal('vaCardModal');
    };

    /* ------------------------------------------------------------------ */
    /* Carteira compartilhada                                              */
    /* ------------------------------------------------------------------ */
    let wallets = [];
    let walletsUnsub = null, walletTxUnsub = null;
    let walletTxs = [];
    const sharedWallet = () => (SHARED_WALLETS_ENABLED ? wallets[0] || null : null);
    function listenWallets(user) {
        if (walletsUnsub) { walletsUnsub(); walletsUnsub = null; }
        if (walletTxUnsub) { walletTxUnsub(); walletTxUnsub = null; }
        wallets = []; walletTxs = [];
        if (!user || !SHARED_WALLETS_ENABLED) return;
        walletsUnsub = db.collection('wallets').where('members', 'array-contains', user.uid).onSnapshot(snap => {
            wallets = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            const w = wallets[0];
            if (walletTxUnsub) { walletTxUnsub(); walletTxUnsub = null; }
            if (w) {
                walletTxUnsub = db.collection('transactions').where('walletId', '==', w.id).onSnapshot(s => {
                    walletTxs = s.docs.map(d => ({ id: d.id, ...d.data() })).filter(t => !t.deleted);
                    renderWallet();
                }, err => console.warn('Carteira:', err && err.code));
            }
            renderPaymentPicker();
            renderWallet();
        }, err => console.warn('Carteiras:', err && err.code));
    }
    function renderWallet() {
        const box = $('vaWalletBox');
        if (!box) return;
        const w = sharedWallet();
        if (!w) {
            box.innerHTML = `<div class="va-empty"><p>Compartilhe despesas com outra pessoa: cada um entra com a própria conta Google, e os lançamentos marcados para a carteira aparecem para os dois.</p>
                <div class="va-row-btns"><button type="button" class="va-btn" onclick="vaCreateWallet()">Criar carteira</button>
                <button type="button" class="va-btn va-btn-ghost" onclick="vaJoinWallet()">Entrar com código</button></div></div>`;
            return;
        }
        const ym = todayISO().slice(0, 7);
        const month = walletTxs.filter(t => String(t.date).slice(0, 7) === ym);
        const byAuthor = {};
        month.forEach(t => { if (t.type === 'expense') byAuthor[t.authorName || 'Membro'] = (byAuthor[t.authorName || 'Membro'] || 0) + (Number(t.value) || 0); });
        const exp = month.filter(t => t.type === 'expense').reduce((s, t) => s + (Number(t.value) || 0), 0);
        const inc = month.filter(t => t.type === 'income').reduce((s, t) => s + (Number(t.value) || 0), 0);
        const recent = [...walletTxs].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 40);
        box.innerHTML = `
            <div class="va-wallet-head"><div><h3>${esc(w.name)}</h3><small>${w.members.length} ${w.members.length === 1 ? 'membro' : 'membros'}</small></div>
              <button type="button" class="va-btn" onclick="vaInviteWallet()">Convidar</button></div>
            <div class="va-wallet-sum"><div><small>Gastos em ${monthLabel(ym).toLowerCase()}</small><strong>${money(exp)}</strong></div>
              <div><small>Entradas</small><strong class="pos">${money(inc)}</strong></div></div>
            ${Object.keys(byAuthor).length ? `<div class="va-top"><div class="va-top-title">Quem gastou</div>${Object.entries(byAuthor).map(([n, v]) =>
                `<div class="va-top-row"><span>${esc(n)}</span><strong>${money(v)}</strong></div>`).join('')}</div>` : ''}
            <div class="va-invoice-items">${recent.map(t => `<div class="va-invoice-item"><div><span>${esc(t.description)}</span>
                <small>${fmtDate(t.date)} · ${esc(t.authorName || '')} · ${getCategoryLabel(t.category)}</small></div>
                <strong class="${t.type === 'income' ? 'pos' : ''}">${t.type === 'income' ? '+' : ''}${money(t.value)}</strong></div>`).join('') || '<p class="va-hint">Nenhum lançamento compartilhado ainda. Na tela de lançar, marque "Lançar na carteira".</p>'}</div>
            <button type="button" class="va-btn va-btn-block va-btn-ghost" onclick="vaLeaveWallet()">Sair da carteira</button>`;
    }
    window.vaCreateWallet = async () => {
        const name = (prompt('Nome da carteira (ex.: Casa)') || '').trim().slice(0, 40);
        if (!name) return;
        await db.collection('wallets').add({ name, ownerId: currentUser.uid, members: [currentUser.uid], createdAt: new Date().toISOString() })
            .then(() => toast('Carteira criada. Toque em Convidar para chamar alguém.'))
            .catch(() => showNotification('Não foi possível criar a carteira', 'error'));
    };
    window.vaInviteWallet = async () => {
        const w = sharedWallet(); if (!w) return;
        const code = rid(12);
        try {
            await db.collection('walletInvites').doc(code).set({ walletId: w.id, createdBy: currentUser.uid, createdAt: new Date().toISOString() });
            const text = `Entre na minha carteira "${plainText(w.name)}" no Vou anotar: abra o app, vá em Carteira compartilhada > Entrar com código e use ${code}`;
            if (navigator.share) await navigator.share({ text }).catch(() => {});
            else { await navigator.clipboard.writeText(code).catch(() => {}); toast(`Código ${code} copiado`, null, null, 8000); }
        } catch (_) { showNotification('Não foi possível gerar o convite', 'error'); }
    };
    window.vaJoinWallet = async () => {
        const code = (prompt('Código do convite') || '').trim().toUpperCase();
        if (code.length < 10) return;
        try {
            const inv = await db.collection('walletInvites').doc(code).get();
            if (!inv.exists) return showNotification('Convite não encontrado', 'error');
            const walletId = inv.data().walletId;
            await db.collection('wallets').doc(walletId).update({ members: firebase.firestore.FieldValue.arrayUnion(currentUser.uid), lastInvite: code });
            toast('Você entrou na carteira');
        } catch (_) { showNotification('Não foi possível entrar na carteira', 'error'); }
    };
    window.vaLeaveWallet = async () => {
        const w = sharedWallet(); if (!w) return;
        if (!confirm(`Sair da carteira "${plainText(w.name)}"? Seus lançamentos continuam na sua conta.`)) return;
        try {
            if (w.ownerId === currentUser.uid && w.members.length === 1) await db.collection('wallets').doc(w.id).delete();
            else await db.collection('wallets').doc(w.id).update({ members: firebase.firestore.FieldValue.arrayRemove(currentUser.uid) });
            toast('Você saiu da carteira');
        } catch (_) { showNotification('Não foi possível sair da carteira', 'error'); }
    };

    /* ------------------------------------------------------------------ */
    /* Excluir conta (LGPD)                                                */
    /* ------------------------------------------------------------------ */
    window.vaOpenDeleteAccount = function () {
        if (!$('vaDeleteModal')) {
            document.body.insertAdjacentHTML('beforeend', `
            <div class="modal-overlay" id="vaDeleteModal">
              <div class="modal va-sheet">
                <div class="modal-header"><h3 class="modal-title">Excluir minha conta</h3>
                  <button class="modal-close" aria-label="Fechar" onclick="closeModal('vaDeleteModal')">&times;</button></div>
                <p class="va-hint">Apaga de forma definitiva todos os seus lançamentos, metas, contas fixas, cartões, orçamentos e comprovantes, e encerra seu acesso. Não dá para desfazer.</p>
                <button type="button" class="va-btn va-btn-block" onclick="exportData()">Baixar uma cópia dos meus dados antes</button>
                <div class="form-group" style="margin-top:14px"><label class="form-label" for="vaDeleteConfirm">DIGITE EXCLUIR PARA CONFIRMAR</label>
                  <input id="vaDeleteConfirm" class="form-input" autocomplete="off" autocapitalize="characters"></div>
                <p class="va-hint" id="vaDeleteStatus" aria-live="polite"></p>
                <div class="btn-group">
                  <button type="button" class="btn va-btn-danger" id="vaDeleteGo" disabled>Excluir tudo</button>
                  <button type="button" class="btn btn-secondary" onclick="closeModal('vaDeleteModal')">Cancelar</button>
                </div>
              </div>
            </div>`);
            $('vaDeleteConfirm').addEventListener('input', e => { $('vaDeleteGo').disabled = e.target.value.trim().toUpperCase() !== 'EXCLUIR'; });
            $('vaDeleteGo').onclick = deleteAccount;
        }
        $('vaDeleteConfirm').value = '';
        $('vaDeleteGo').disabled = true;
        $('vaDeleteStatus').textContent = '';
        showModal('vaDeleteModal');
    };

    async function deleteAccount() {
        const user = auth.currentUser;
        if (!user) return;
        const status = msg => { $('vaDeleteStatus').textContent = msg; };
        $('vaDeleteGo').disabled = true;
        try {
            status('Confirmando sua identidade…');
            const nat = window.vaNativeAuth && window.vaNativeAuth();
            if (nat) {   // no app a janela do Google não abre: confirma pelo login do aparelho
                const r = await nat.signInWithGoogle({ skipNativeAuth: true });
                const c = r && r.credential;
                if (!c || !c.idToken) throw new Error('sem credencial');
                await user.reauthenticateWithCredential(firebase.auth.GoogleAuthProvider.credential(c.idToken, c.accessToken));
            } else await user.reauthenticateWithPopup(googleProvider);
            const uid = user.uid;
            const delQuery = async (q, label) => {
                status(`Apagando ${label}…`);
                for (;;) {
                    const snap = await q.limit(400).get();
                    if (snap.empty) break;
                    const b = db.batch();
                    snap.docs.forEach(d => b.delete(d.ref));
                    await b.commit();
                    if (snap.size < 400) break;
                }
            };
            await delQuery(db.collection('transactions').where('userId', '==', uid), 'lançamentos');
            await delQuery(db.collection('goals').where('userId', '==', uid), 'metas');
            await delQuery(db.collection('contasFixas').where('userId', '==', uid), 'contas fixas');
            await delQuery(db.collection('users').doc(uid).collection('data'), 'backups');
            // Cada backup guarda o conteúdo em pedaços próprios, que não somem junto com ele
            const copias = await db.collection('users').doc(uid).collection('backups').get();
            for (const c of copias.docs) {
                await delQuery(c.ref.collection('parts'), 'backups');
                await c.ref.delete();
            }
            if (SHARED_WALLETS_ENABLED) {
                for (const w of wallets) {
                    try {
                        if (w.ownerId === uid && w.members.length === 1) await db.collection('wallets').doc(w.id).delete();
                        else await db.collection('wallets').doc(w.id).update({ members: firebase.firestore.FieldValue.arrayRemove(uid) });
                    } catch (_) {}
                }
            }
            status('Apagando comprovantes…');
            try {
                const list = await storage.ref(`receipts/${uid}`).listAll();
                await Promise.all(list.items.map(i => i.delete().catch(() => {})));
            } catch (_) {}
            await db.collection('userSettings').doc(uid).delete().catch(() => {});
            await db.collection('users').doc(uid).delete().catch(() => {});
            status('Encerrando a conta…');
            await user.delete();
            Object.keys(localStorage).filter(k => k.includes(uid)).forEach(k => localStorage.removeItem(k));
            try { await db.terminate(); await db.clearPersistence(); } catch (_) {}
            status('Conta excluída.');
            setTimeout(() => location.reload(), 1200);
        } catch (err) {
            console.error('Falha ao excluir conta:', err);
            status(err && err.code === 'auth/popup-closed-by-user' ? 'Confirmação cancelada. Nada foi apagado da sua conta de acesso.' :
                'Não foi possível concluir. Tente de novo; o que já foi apagado não volta.');
            $('vaDeleteGo').disabled = false;
        }
    }

    /* ------------------------------------------------------------------ */
    /* Telas novas (menu)                                                   */
    /* ------------------------------------------------------------------ */
    function ensureScreens() {
        const goals = $('goals');
        if (!goals || $('cartoes')) return;
        goals.insertAdjacentHTML('afterend', `
            <div id="cartoes" class="tab-content"><div class="card">
              <h2 class="mb-2">Cartões de crédito</h2>
              <div id="vaCardsList"></div>
            </div></div>
            <div id="carteira" class="tab-content"><div class="card">
              <h2 class="mb-2">Carteira compartilhada</h2>
              <div id="vaWalletBox"></div>
            </div></div>`);
        const anchor = document.querySelector('.menu-item[onclick*="contas-fixas"]');
        if (anchor) {
            anchor.insertAdjacentHTML('afterend', `
            <button class="menu-item" onclick="showTab('cartoes', this)">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="3"></rect><line x1="2.5" y1="10" x2="21.5" y2="10"></line><line x1="6" y1="15" x2="9" y2="15"></line></svg>
                <span>Cartões</span>
            </button>` + (SHARED_WALLETS_ENABLED ? `
            <button class="menu-item" onclick="showTab('carteira', this)">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"></circle><circle cx="17" cy="9.5" r="2.6"></circle><path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5"></path><path d="M15.5 14.2c2.6-.3 4.8 1.2 5.5 4.3"></path></svg>
                <span>Carteira compartilhada</span>
            </button>` : ''));
        }
        // Excluir conta, no fim da tela de Backup
        const backupCard = $('backup') && $('backup').querySelector('.card');
        if (backupCard && !$('vaDeleteCard')) {
            $('backup').insertAdjacentHTML('beforeend', `
            <div class="card va-danger-card" id="vaDeleteCard">
              <h3>Excluir minha conta</h3>
              <p class="va-hint">Apaga todos os seus dados deste app de forma definitiva.</p>
              <button type="button" class="va-btn va-btn-danger-ghost" onclick="vaOpenDeleteAccount()">Excluir conta e dados</button>
            </div>`);
        }
    }

    function hook(name, after) {
        const orig = window[name];
        if (typeof orig !== 'function' || orig._vaHook2) return;
        const wrapped = function () { const r = orig.apply(this, arguments); try { after.apply(this, arguments); } catch (e) { console.warn(e); } return r; };
        wrapped._vaHook2 = true;
        window[name] = wrapped;
    }

    let lastUid;
    function init() {
        ensureScreens();
        ensurePaymentPicker();
        hookAddTransaction();
        hook('showTab', tab => {
            if (tab === 'cartoes') renderCards();
            if (tab === 'carteira') renderWallet();
            if (tab === 'new-transaction') renderPaymentPicker();
        });
        hook('updateAllViews', () => { if ($('cartoes') && $('cartoes').classList.contains('active')) renderCards(); });
        hook('setTransactionType', renderPaymentPicker);
        hook('clearTransactionForm', () => { if ($('vaPaySelect')) $('vaPaySelect').value = ''; if ($('vaInstSelect')) $('vaInstSelect').value = '1'; updatePayHint(); });
        auth.onAuthStateChanged(user => {
            const uid = user ? user.uid : null;
            if (uid === lastUid) return;
            lastUid = uid;
            listenSettings(user);
            listenWallets(user);
        });
        renderPaymentPicker();
    }
    if (document.readyState === 'complete') setTimeout(init, 10);
    else window.addEventListener('load', () => setTimeout(init, 10));
})();

/* ====================================================================== */
/* Backup automático na conta Google (fica no Firebase, ligado ao login)  */
/* ====================================================================== */
(function () {
    const KEEP = 30;                 // quantos backups diários guardar
    const PART = 700 * 1024;         // pedaço máximo por documento (limite do Firestore é 1 MB)
    const COLS = ['transactions', 'goals', 'contasFixas'];
    let enabled = true, running = false, lastInfo = null;
    const $ = id => document.getElementById(id);
    const bRef = uid => db.collection('users').doc(uid).collection('backups');
    const fmt = iso => { try { return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); } catch (_) { return iso; } };

    async function snapshot(uid) {
        const data = {};
        for (const c of COLS) {
            const qs = await db.collection(c).where('userId', '==', uid).get({ source: 'server' });
            data[c] = qs.docs.map(d => ({ id: d.id, ...d.data() }));
        }
        const s = await db.collection('userSettings').doc(uid).get({ source: 'server' });
        data.userSettings = s.exists ? s.data() : null;
        return data;
    }

    async function runBackup(manual) {
        const user = auth.currentUser;
        if (!user || running) return;
        running = true; renderCard();
        try {
            const data = await snapshot(user.uid);
            const json = JSON.stringify(data);
            const parts = [];
            for (let i = 0; i < json.length; i += PART) parts.push(json.slice(i, i + PART));
            const id = new Date().toISOString().slice(0, 10);
            const ref = bRef(user.uid).doc(id);
            for (let i = 0; i < parts.length; i++) await ref.collection('parts').doc(String(i)).set({ d: parts[i] });
            const info = { createdAt: new Date().toISOString(), parts: parts.length, counts: Object.fromEntries(COLS.map(c => [c, data[c].length])), size: json.length };
            await ref.set(info);
            lastInfo = { id, ...info };
            // apaga os mais antigos
            const all = await bRef(user.uid).orderBy('createdAt', 'desc').get();
            for (const d of all.docs.slice(KEEP)) {
                const ps = await d.ref.collection('parts').get();
                for (const p of ps.docs) await p.ref.delete();
                await d.ref.delete();
            }
            if (manual) showNotification('Backup salvo na sua conta Google', 'success');
            if (driveOn) await driveUpload(json, id, manual);
        } catch (e) {
            console.warn('Backup automático falhou:', e);
            if (manual) showNotification('Não foi possível fazer o backup: ' + (e.message || e), 'error');
        } finally { running = false; renderCard(); }
    }

    /* ---------- Cópia no Google Drive (pasta "Vou anotar - Backups") ---------- */
    let driveOn = localStorage.getItem('vaDriveOn') !== '0';  // ligado por padrão
    let driveToken = null, driveExp = 0;
    const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
    const lastDrive = () => localStorage.getItem('vaDriveLast') || '';

    // Pede o acesso ao Drive (precisa de toque do usuário: abre a janela do Google).
    async function driveAuth() {
        const nat = window.vaNativeAuth && window.vaNativeAuth();
        if (nat) {   // app Android: pede o Drive pelo login nativo
            const r = await nat.signInWithGoogle({ skipNativeAuth: true, scopes: [DRIVE_SCOPE] });
            driveToken = r && r.credential && r.credential.accessToken;
            if (!driveToken) throw new Error('o Google não liberou o acesso ao Drive');
            driveExp = Date.now() + 50 * 60 * 1000;
            return driveToken;
        }
        const p = new firebase.auth.GoogleAuthProvider();
        p.addScope(DRIVE_SCOPE);
        p.setCustomParameters({ login_hint: (auth.currentUser && auth.currentUser.email) || '' });
        const r = await auth.currentUser.reauthenticateWithPopup(p);
        driveToken = r.credential && r.credential.accessToken;
        if (!driveToken) throw new Error('o Google não liberou o acesso ao Drive');
        driveExp = Date.now() + 50 * 60 * 1000;
        return driveToken;
    }
    async function dfetch(url, opt) {
        const r = await fetch(url, { ...(opt || {}), headers: { Authorization: 'Bearer ' + driveToken, ...((opt && opt.headers) || {}) } });
        if (!r.ok) throw new Error('Drive ' + r.status + ': ' + (await r.text()).slice(0, 160));
        return r.json();
    }
    async function driveFolder() {
        const q = encodeURIComponent("name='Vou anotar - Backups' and mimeType='application/vnd.google-apps.folder' and trashed=false");
        const l = await dfetch('https://www.googleapis.com/drive/v3/files?fields=files(id)&q=' + q);
        if (l.files && l.files.length) return l.files[0].id;
        const f = await dfetch('https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Vou anotar - Backups', mimeType: 'application/vnd.google-apps.folder' }) });
        return f.id;
    }
    async function driveUpload(json, id, interactive) {
        try {
            if (!driveToken || Date.now() > driveExp) {
                if (!interactive) { renderCard(); return false; }   // sem toque não dá para abrir a janela do Google
                await driveAuth();
            }
            const folder = await driveFolder();
            const name = 'vou-anotar-backup-' + id + '.json';
            const q = encodeURIComponent("name='" + name + "' and '" + folder + "' in parents and trashed=false");
            const ex = await dfetch('https://www.googleapis.com/drive/v3/files?fields=files(id)&q=' + q);
            const boundary = 'va' + Date.now();
            const meta = ex.files && ex.files.length ? {} : { name, parents: [folder], mimeType: 'application/json' };
            const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
                '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n' + json + '\r\n--' + boundary + '--';
            const url = ex.files && ex.files.length
                ? 'https://www.googleapis.com/upload/drive/v3/files/' + ex.files[0].id + '?uploadType=multipart'
                : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
            await dfetch(url, { method: ex.files && ex.files.length ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
            // mantém só os 30 mais novos no Drive
            const all = await dfetch('https://www.googleapis.com/drive/v3/files?orderBy=name desc&pageSize=100&fields=files(id,name)&q=' + encodeURIComponent("'" + folder + "' in parents and trashed=false"));
            for (const f of (all.files || []).slice(KEEP)) await fetch('https://www.googleapis.com/drive/v3/files/' + f.id, { method: 'DELETE', headers: { Authorization: 'Bearer ' + driveToken } });
            localStorage.setItem('vaDriveLast', new Date().toISOString());
            if (interactive) showNotification('Cópia salva no seu Google Drive', 'success');
            return true;
        } catch (e) {
            console.warn('Drive:', e);
            if (interactive) showNotification('Não foi possível salvar no Drive: ' + (e.message || e), 'error');
            return false;
        } finally { renderCard(); }
    }
    // Num toque: abre a janela do Google primeiro (se precisar) e depois faz o backup.
    async function backupNowFromTap() {
        if (driveOn && (!driveToken || Date.now() > driveExp)) {
            try { await driveAuth(); } catch (e) { showNotification('Drive não conectado: ' + (e.message || e), 'error'); }
        }
        return runBackup(true);
    }
    const drivePending = () => driveOn && (!lastDrive() || Date.now() - new Date(lastDrive()).getTime() > 20 * 3600 * 1000);

    async function listBackups() {
        const user = auth.currentUser; if (!user) return [];
        const qs = await bRef(user.uid).orderBy('createdAt', 'desc').limit(KEEP).get();
        return qs.docs.map(d => ({ id: d.id, ...d.data() }));
    }

    async function restoreBackup(id) {
        const user = auth.currentUser; if (!user) return;
        if (!confirm('Restaurar o backup de ' + id.split('-').reverse().join('/') + '?\n\nOs lançamentos, metas e contas fixas daquele dia voltam como estavam. O que você criou depois continua no app.')) return;
        try {
            showNotification('Restaurando...', 'info');
            const ref = bRef(user.uid).doc(id);
            const meta = (await ref.get()).data();
            let json = '';
            for (let i = 0; i < meta.parts; i++) json += (await ref.collection('parts').doc(String(i)).get()).data().d;
            const data = JSON.parse(json);
            let batch = db.batch(), n = 0, total = 0;
            for (const c of COLS) for (const item of (data[c] || [])) {
                const { id: docId, ...rest } = item;
                batch.set(db.collection(c).doc(docId), { ...rest, userId: user.uid });
                if (++n >= 400) { await batch.commit(); batch = db.batch(); n = 0; }
                total++;
            }
            if (data.userSettings) { batch.set(db.collection('userSettings').doc(user.uid), { ...data.userSettings, userId: user.uid }); n++; }
            if (n) await batch.commit();
            showNotification(total + ' itens restaurados', 'success');
        } catch (e) {
            console.error(e);
            showNotification('Erro ao restaurar: ' + (e.message || e), 'error');
        }
    }

    async function setEnabled(v) {
        enabled = v; renderCard();
        if (auth.currentUser) await db.collection('userSettings').doc(auth.currentUser.uid)
            .set({ userId: auth.currentUser.uid, autoBackup: v, updatedAt: new Date().toISOString() }, { mergeFields: ['userId', 'autoBackup', 'updatedAt'] });
        if (v) maybeAuto();
    }

    async function maybeAuto() {
        if (!enabled || !auth.currentUser || !navigator.onLine) return;
        try {
            const last = (await listBackups())[0];
            lastInfo = last || null; renderCard();
            if (!last || Date.now() - new Date(last.createdAt).getTime() > 20 * 3600 * 1000) runBackup(false);
            else updateDriveBar();
        } catch (e) { console.warn('Backup automático:', e); }
    }

    function ensureCard() {
        if ($('vaAutoBackupCard') || !$('backup')) return;
        const card = document.createElement('div');
        card.className = 'card'; card.id = 'vaAutoBackupCard';
        card.innerHTML = `
            <h3 style="font-size:1.1rem;font-weight:700;margin-bottom:4px;">Backup automático na sua conta Google</h3>
            <p style="font-size:.88rem;color:var(--dark-text-3);margin-bottom:12px;">Todo dia o app guarda uma cópia de tudo na sua conta (<span id="vaBkEmail"></span>). Se trocar ou perder o celular, é só entrar com a mesma conta Google. Ficam os últimos ${KEEP} dias.</p>
            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;margin-bottom:10px;">
                <input type="checkbox" id="vaBkToggle" style="width:20px;height:20px;"> <strong>Fazer backup automático todo dia</strong>
            </label>
            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;margin-bottom:10px;">
                <input type="checkbox" id="vaDrToggle" style="width:20px;height:20px;"> <strong>Guardar também uma cópia no meu Google Drive</strong>
            </label>
            <div id="vaBkStatus" style="font-size:.9rem;margin-bottom:4px;"></div>
            <div id="vaDrStatus" style="font-size:.9rem;margin-bottom:10px;"></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-primary" id="vaBkNow">Fazer backup agora</button>
                <button type="button" class="btn btn-secondary" id="vaBkList">Ver backups / restaurar</button>
            </div>
            <div id="vaBkItems" style="margin-top:10px;"></div>`;
        const first = $('backup').querySelector('.card');
        $('backup').insertBefore(card, first);
        $('vaBkToggle').addEventListener('change', e => setEnabled(e.target.checked));
        $('vaBkNow').addEventListener('click', backupNowFromTap);
        $('vaDrToggle').addEventListener('change', async e => {
            if (!e.target.checked) { driveOn = false; localStorage.setItem('vaDriveOn', '0'); renderCard(); return; }
            try {
                await driveAuth();
                driveOn = true; localStorage.setItem('vaDriveOn', '1');
                await runBackup(true);
            } catch (err) {
                e.target.checked = false;
                showNotification('Drive não conectado: ' + (err.message || err), 'error');
            }
            renderCard();
        });
        $('vaBkList').addEventListener('click', async () => {
            const box = $('vaBkItems'); box.textContent = 'Carregando...';
            try {
                const items = await listBackups();
                if (!items.length) { box.textContent = 'Nenhum backup ainda.'; return; }
                box.innerHTML = '';
                for (const b of items) {
                    const row = document.createElement('div');
                    row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-top:1px solid rgba(127,127,127,.2);';
                    const c = b.counts || {};
                    row.innerHTML = `<span>${fmt(b.createdAt)} · ${c.transactions || 0} lançamentos</span>`;
                    const btn = document.createElement('button');
                    btn.type = 'button'; btn.className = 'btn btn-secondary'; btn.textContent = 'Restaurar';
                    btn.addEventListener('click', () => restoreBackup(b.id));
                    row.appendChild(btn); box.appendChild(row);
                }
            } catch (e) { box.textContent = 'Erro ao listar: ' + (e.message || e); }
        });
        renderCard();
    }

    function renderCard() {
        if (!$('vaAutoBackupCard')) return;
        const u = auth.currentUser;
        $('vaBkEmail').textContent = u ? (u.email || 'conta Google') : 'faça login';
        $('vaBkToggle').checked = enabled;
        $('vaBkNow').disabled = !u || running;
        $('vaBkStatus').textContent = running ? 'Fazendo backup...'
            : lastInfo ? 'Último backup: ' + fmt(lastInfo.createdAt)
            : (u ? 'Ainda sem backup.' : 'Entre com sua conta Google para ativar.');
        $('vaDrToggle').checked = driveOn;
        const ds = $('vaDrStatus');
        ds.textContent = !driveOn ? '' : (lastDrive() ? 'Última cópia no Drive: ' + fmt(lastDrive()) : 'Ainda sem cópia no Drive.');
        updateDriveBar();
    }

    // Faixa discreta quando a cópia do Drive do dia está pendente (o Google exige um toque para liberar).
    function updateDriveBar() {
        let bar = $('vaDriveBar');
        const show = auth.currentUser && drivePending() && !running;
        if (!show) { if (bar) bar.remove(); return; }
        if (bar) return;
        bar = document.createElement('div');
        bar.id = 'vaDriveBar';
        bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:84px;z-index:9000;display:flex;align-items:center;gap:10px;justify-content:space-between;background:#312e81;color:#fff;padding:10px 14px;border-radius:12px;box-shadow:0 6px 20px rgba(0,0,0,.3);font-size:.9rem;max-width:520px;margin:0 auto;';
        bar.innerHTML = '<span>Salvar a cópia de hoje no seu Google Drive</span>';
        const go = document.createElement('button');
        go.type = 'button'; go.className = 'btn btn-primary'; go.textContent = 'Enviar';
        go.addEventListener('click', () => { bar.remove(); backupNowFromTap(); });
        const x = document.createElement('button');
        x.type = 'button'; x.textContent = '✕'; x.style.cssText = 'background:none;border:0;color:#fff;font-size:1rem;cursor:pointer;';
        x.addEventListener('click', () => bar.remove());
        const w = document.createElement('div'); w.style.cssText = 'display:flex;gap:6px;align-items:center;';
        w.append(go, x); bar.appendChild(w);
        document.body.appendChild(bar);
    }

    function init() {
        ensureCard();
        let lastUid = null;
        auth.onAuthStateChanged(async user => {
            const uid = user ? user.uid : null;
            if (uid === lastUid) return;
            lastUid = uid; lastInfo = null; enabled = true; renderCard();
            if (!user) return;
            try {
                const s = await db.collection('userSettings').doc(uid).get();
                if (s.exists && s.data().autoBackup === false) enabled = false;
            } catch (_) {}
            renderCard();
            setTimeout(maybeAuto, 15000);
        });
        // app aberto por muito tempo: confere de novo a cada 6 h
        setInterval(maybeAuto, 6 * 3600 * 1000);
    }
    if (document.readyState === 'complete') setTimeout(init, 20);
    else window.addEventListener('load', () => setTimeout(init, 20));
})();
