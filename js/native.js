/* Comportamento de aplicativo no celular: botão Voltar, teclado aberto, arquivos salvos, voz, lembretes e
   compartilhar. No app Android usa os recursos do aparelho (window.Capacitor); no navegador, nada disso existe
   e cada parte segue o caminho normal. */
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const cap = () => {
        const C = window.Capacitor;
        return C && C.isNativePlatform && C.isNativePlatform() ? (C.Plugins || {}) : {};
    };
    const nativo = nome => cap()[nome] || null;
    window.vaNativo = nativo;
    const base64 = blob => new Promise((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(',')[1] || '');
        r.onerror = () => no(r.error);
        r.readAsDataURL(blob);
    });

    /* ---------------- Salvar arquivos (planilha, backup, gráfico, comprovante) ---------------- */
    async function salvar(blob, name, abrir) {
        const r = await nativo('VouAnotar').salvar({ data: await base64(blob), name, mime: (blob.type || 'application/octet-stream').split(';')[0], abrir: !!abrir });
        if (!abrir) showNotification('Salvo em ' + ((r && r.pasta) || 'Downloads'), 'success');
    }
    window.vaSalvarArquivo = salvar;
    // O aplicativo não baixa link com "download" sozinho: o arquivo é entregue ao aparelho aqui.
    const clique = HTMLAnchorElement.prototype.click;
    function interceptar(a) {
        if (!nativo('VouAnotar') || !a.hasAttribute('download') || !/^(blob|data):/.test(a.href)) return false;
        // Lê já: quem criou o link costuma apagar o endereço logo depois do clique.
        fetch(a.href).then(r => r.blob()).then(b => salvar(b, a.download || 'arquivo'))
            .catch(e => { console.error('Salvar arquivo:', e); showNotification('Não foi possível salvar o arquivo', 'error'); });
        return true;
    }
    HTMLAnchorElement.prototype.click = function () { if (!interceptar(this)) clique.call(this); };
    document.addEventListener('click', e => {
        const a = e.target instanceof Element && e.target.closest('a[download]');
        if (a && interceptar(a)) e.preventDefault();
    });

    /* ---------------- Voltar do celular ---------------- */
    const fechar = {
        receiptReviewModal: () => closeReceiptReview(),
        receiptEditModal: () => cancelReceiptEdit(),
        voiceTransactionModal: () => closeVoiceModal()
    };
    function voltar() {
        if ($('vaReciboEscolha')) { $('vaReciboEscolha').remove(); return true; }
        if ($('customDateModal') && $('customDateModal').classList.contains('active')) { closeCustomDateModal(); return true; }
        const janelas = [...document.querySelectorAll('.modal-overlay.active')];
        if (janelas.length) {
            const z = e => Number(getComputedStyle(e).zIndex) || 0;
            const topo = janelas.reduce((a, b) => (z(b) >= z(a) ? b : a));
            (fechar[topo.id] || (() => closeModal(topo.id)))();
            return true;
        }
        if ($('calcOverlay') && $('calcOverlay').classList.contains('active')) { toggleCalculator(); return true; }
        if ($('sideMenu') && $('sideMenu').classList.contains('active')) { closeMenu(); return true; }
        if ($('fabSpeedDialMenu') && $('fabSpeedDialMenu').classList.contains('active')) { closeFabSpeedDial(); return true; }
        if (window.dashMonthPopoverOpen && typeof toggleDashboardMonthPopover === 'function') { toggleDashboardMonthPopover(); return true; }
        const aba = document.querySelector('.tab-content.active');
        if (aba && aba.id !== 'dashboard') { showTab('dashboard'); window.scrollTo(0, 0); return true; }
        return false;
    }
    window.vaVoltar = voltar;
    function ligarVoltar() {
        const app = nativo('App');
        if (app && app.addListener) {
            app.addListener('backButton', () => { if (!voltar()) (app.minimizeApp || app.exitApp)(); });
            return;
        }
        if (!matchMedia('(pointer: coarse)').matches) return;
        const guarda = () => history.pushState({ vaGuarda: true }, '');
        guarda();
        window.addEventListener('popstate', () => { if (voltar()) guarda(); else history.back(); });
    }

    /* ---------------- Teclado aberto: libera espaço e mantém o campo à vista ---------------- */
    function acompanharTeclado() {
        if (!matchMedia('(pointer: coarse)').matches) return;
        const vv = window.visualViewport;
        const altura = () => (vv ? vv.height * vv.scale : innerHeight);
        let maior = altura(), largura = innerWidth;
        const digita = e => e && e.matches('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea') && !e.readOnly;
        const ver = () => {
            if (innerWidth !== largura) { largura = innerWidth; maior = altura(); }
            maior = Math.max(maior, altura());
            const aberto = digita(document.activeElement) && maior - altura() > 140;
            if (aberto === document.body.classList.contains('va-teclado')) return;
            document.body.classList.toggle('va-teclado', aberto);
            if (aberto) setTimeout(() => document.activeElement && document.activeElement.scrollIntoView({ block: 'center' }), 60);
        };
        (vv || window).addEventListener('resize', ver);
        document.addEventListener('focusout', () => setTimeout(ver, 80));
    }
    // Tecla certa e maiúsculas do teclado do aparelho, também nos campos criados depois.
    function ajustarCampo(c) {
        if (c.dataset.vaTecla) return;
        c.dataset.vaTecla = '1';
        if (c.type === 'search') { if (!c.enterKeyHint) c.enterKeyHint = 'search'; }
        else if (c.matches('textarea, input[type=text]') && !c.readOnly) {
            if (!c.hasAttribute('autocapitalize')) c.setAttribute('autocapitalize', 'sentences');
            if (!c.hasAttribute('spellcheck')) c.spellcheck = true;
            if (c.tagName === 'INPUT' && !c.enterKeyHint) c.enterKeyHint = 'done';
        } else if (c.type === 'number' && !c.enterKeyHint) c.enterKeyHint = 'done';
    }
    document.addEventListener('focusin', e => { if (e.target instanceof Element && e.target.matches('input, textarea')) ajustarCampo(e.target); });
    document.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'search') e.target.blur();
    });

    /* ---------------- Comprovante: câmera, galeria ou PDF ---------------- */
    window.vaEscolherRecibo = function (input) {
        if ($('vaReciboEscolha')) return;
        const opcoes = [
            ['Tirar foto', 'image/*', true, '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>'],
            // O tipo genérico a mais evita a grade cinza do Chrome em alguns celulares; o arquivo é conferido depois.
            ['Escolher da galeria', 'image/*,application/octet-stream', false, '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>'],
            ['Arquivo PDF', 'application/pdf', false, '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>']
        ];
        const fundo = document.createElement('div');
        fundo.id = 'vaReciboEscolha';
        fundo.className = 'va-escolha';
        fundo.innerHTML = '<div class="va-escolha-caixa" role="dialog" aria-modal="true" aria-label="Adicionar comprovante"><h3>Adicionar comprovante</h3>' +
            opcoes.map((o, i) => `<button type="button" data-i="${i}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${o[3]}</svg>${o[0]}</button>`).join('') +
            '<button type="button" class="va-escolha-cancelar">Cancelar</button></div>';
        fundo.addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b && e.target !== fundo) return;
            fundo.remove();
            if (!b || b.dataset.i === undefined) return;
            const [, tipos, camera] = opcoes[Number(b.dataset.i)];
            input.accept = tipos;
            if (camera) input.setAttribute('capture', 'environment'); else input.removeAttribute('capture');
            input.click();
        });
        document.body.appendChild(fundo);
    };

    /* ---------------- Voz pelo reconhecimento do aparelho ---------------- */
    window.vaOuvir = async function () {
        const r = await nativo('VouAnotar').ouvir({ aviso: 'Fale o valor e a descrição' });
        return ((r && r.texto) || '').trim();
    };

    /* ---------------- Lembretes das contas no app Android ---------------- */
    const avisos = () => nativo('LocalNotifications');
    window.vaLembretes = {
        disponivel: () => !!avisos(),
        permitir: async () => (await avisos().requestPermissions()).display === 'granted',
        permitido: async () => (await avisos().checkPermissions()).display === 'granted',
        testar: () => avisos().schedule({ notifications: [{ id: 1, title: 'Lembretes ligados', body: 'Você vai receber os avisos das contas aqui.', schedule: { at: new Date(Date.now() + 1500), allowWhileIdle: true } }] }),
        limpar: async () => {
            const p = await avisos().getPending();
            if (p.notifications.length) await avisos().cancel({ notifications: p.notifications.map(n => ({ id: n.id })) });
        },
        // lista: [{ quando: Date, titulo, texto }]. Troca tudo: conta paga ou apagada deixa de avisar.
        agendar: async lista => {
            await window.vaLembretes.limpar();
            const proximos = lista.filter(l => l.quando > new Date()).sort((a, b) => a.quando - b.quando).slice(0, 60);
            if (proximos.length) await avisos().schedule({ notifications: proximos.map((l, i) => ({ id: 100 + i, title: l.titulo, body: l.texto, schedule: { at: l.quando, allowWhileIdle: true } })) });
        }
    };

    /* ---------------- Comprovante enviado por outro app (Compartilhar) ---------------- */
    async function receberCompartilhado() {
        try {
            const r = await nativo('VouAnotar').compartilhado();
            if (!r || (!r.data && !r.erro)) return;
            if (r.erro) { showNotification(r.erro, 'error'); return; }
            const bytes = Uint8Array.from(atob(r.data), c => c.charCodeAt(0));
            pendingSharedReceiptFile = new File([bytes], r.name || 'comprovante', { type: r.mime });
            if (currentUser) processPendingSharedReceipt();
        } catch (e) { console.error('Compartilhado:', e); }
    }

    function iniciar() {
        ligarVoltar();
        acompanharTeclado();
        const p = nativo('VouAnotar');
        if (p) {
            if (p.addListener) p.addListener('compartilhado', receberCompartilhado);
            receberCompartilhado();
        }
    }
    if (document.readyState === 'complete') iniciar();
    else window.addEventListener('load', iniciar);
})();
