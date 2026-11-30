// Siart AI — login, planos, configurações, cookies e efeito de onda no clique.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach((c) => { if (c != null) e.append(c.nodeType ? c : document.createTextNode(c)); });
    return e;
  };
  const api = async (path, opts = {}) => {
    const r = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Erro ' + r.status), { status: r.status, body: j });
    return j;
  };
  const logo = () => { const d = document.createElement('div'); d.innerHTML = '<svg class="logo" aria-hidden="true"><use href="#moon"/></svg>'; return d.firstChild; };
  const brl = (n) => 'US$ ' + n.toFixed(2).replace('.', ',');
  const PLAN_NAMES = { free: 'Free', pro: 'Pro', super: 'Super', ultra: 'Ultra' };
  const RANK = { free: 0, pro: 1, super: 2, ultra: 3 };
  const st = { status: null, account: null, period: 'monthly', selected: 'pro', pick: false, poll: null, pickShown: false };
  const SiartAuth = { active: false };
  window.SiartAuth = SiartAuth;

  // ================= Onda no clique (estilo ChatGPT) =================
  const RIP = 'button, .g-btn, .btn-new, .btn-sm, .tier, [role="tab"]';
  document.addEventListener('pointerdown', (ev) => {
    if (ev.button > 0 || !(ev.target instanceof Element)) return;
    const el = ev.target.closest(RIP);
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    const r = el.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    const d = Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y)) * 2;
    if (!el.classList.contains('rip-host') && !el.classList.contains('rip-host-pos')) {
      el.classList.add(getComputedStyle(el).position === 'static' ? 'rip-host' : 'rip-host-pos');
    }
    const w = h('span', { class: 'rip' });
    w.style.width = w.style.height = d + 'px'; w.style.left = (x - d / 2) + 'px'; w.style.top = (y - d / 2) + 'px';
    el.append(w);
    w.addEventListener('animationend', () => w.remove());
    setTimeout(() => w.remove(), 1200);
  }, { passive: true });

  // ================= Fundo de quebra-cabeça em movimento =================
  const PALETTE = ['#10b981', '#f59e0b', '#ef4444', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#eab308', '#22d3ee', '#6366f1', '#84cc16'];
  function startPuzzle(canvas) {
    const ctx = canvas.getContext('2d');
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let tiles = [], W = 0, H = 0, raf = 0;
    const seeded = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    function layout() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const rng = seeded(20261130), out = [], minS = Math.min(W, H) * 0.17;
      (function split(x, y, w, hh, d) {
        if (d >= 5 || (w < minS * 1.9 && hh < minS * 1.9) || (d >= 2 && rng() < 0.2)) { out.push({ x, y, w, h: hh }); return; }
        const vertical = w / hh > 1.15 ? true : (hh / w > 1.15 ? false : rng() < 0.5), r = 0.34 + rng() * 0.32;
        if (vertical) { split(x, y, w * r, hh, d + 1); split(x + w * r, y, w * (1 - r), hh, d + 1); }
        else { split(x, y, w, hh * r, d + 1); split(x, y + hh * r, w, hh * (1 - r), d + 1); }
      })(-20, -20, W + 40, H * 0.82 + 20, 0);
      tiles = out.map((t, i) => ({
        ...t, color: PALETTE[Math.floor(rng() * PALETTE.length)], phase: rng() * 6.28, sp: 0.28 + rng() * 0.35, amp: 5 + rng() * 11,
        rot: (rng() - 0.5) * 0.03, knob: Math.floor(rng() * 4), z: rng(), i,
      })).sort((a, b) => a.z - b.z);
    }
    function shade(hex, k) {
      const n = parseInt(hex.slice(1), 16), f = (v) => Math.max(0, Math.min(255, Math.round(v + (k > 0 ? (255 - v) * k : v * k))));
      return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
    }
    function rr(x, y, w, hh, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + hh, r); ctx.arcTo(x + w, y + hh, x, y + hh, r); ctx.arcTo(x, y + hh, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
    function frame(ms) {
      const t = ms / 1000, g = 7;
      ctx.clearRect(0, 0, W, H);
      for (const k of tiles) {
        const dx = Math.sin(t * k.sp + k.phase) * k.amp, dy = Math.cos(t * k.sp * 0.8 + k.phase) * k.amp;
        const cx = k.x + k.w / 2 + dx, cy = k.y + k.h / 2 + dy, w = k.w - g * 2, hh = k.h - g * 2;
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(Math.sin(t * k.sp * 0.6 + k.phase) * k.rot);
        const grad = ctx.createLinearGradient(-w / 2, -hh / 2, w / 2, hh / 2);
        const pulse = 0.06 * Math.sin(t * 0.7 + k.phase);
        grad.addColorStop(0, shade(k.color, 0.14 + pulse)); grad.addColorStop(1, shade(k.color, -0.16 + pulse));
        ctx.fillStyle = grad; rr(-w / 2, -hh / 2, w, hh, Math.min(18, w / 4, hh / 4)); ctx.fill();
        // "pino" de quebra-cabeça em um dos lados
        const kr = Math.min(w, hh) * 0.13; let bx = 0, by = 0;
        if (k.knob === 0) by = -hh / 2; else if (k.knob === 1) bx = w / 2; else if (k.knob === 2) by = hh / 2; else bx = -w / 2;
        ctx.fillStyle = shade(k.color, 0.02); ctx.beginPath(); ctx.arc(bx, by, kr, 0, 6.2832); ctx.fill();
        ctx.restore();
      }
      if (!reduce) raf = requestAnimationFrame(frame);
    }
    layout(); frame(0);
    const onResize = () => { layout(); if (reduce) frame(0); };
    window.addEventListener('resize', onResize);
    if (!reduce) raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); };
  }

  // ================= Login =================
  let loginEl = null, stopPuzzle = null;
  const GOOGLE_G = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"/><path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>';
  function showLogin(s) {
    s = s || st.status || {};
    if (!loginEl) {
      const canvas = h('canvas', { id: 'puzzle', 'aria-hidden': 'true' });
      const google = s.login && s.login.google;
      const g = h('a', { class: 'g-btn', href: google ? '/auth/google' : '#', 'aria-disabled': google ? false : 'true' }, h('span', { class: 'gi' }), h('span', { text: 'Continuar com o Google' }));
      g.firstChild.innerHTML = GOOGLE_G; g.firstChild.style.display = 'flex'; g.firstChild.style.position = 'relative'; g.firstChild.style.zIndex = '1';
      g.firstChild.firstChild.style.width = g.firstChild.firstChild.style.height = '20px';
      const err = h('p', { class: 'auth-err', role: 'alert' });
      const q = new URLSearchParams(location.search).get('login');
      const msgs = { cancelled: 'Login cancelado. Tente de novo quando quiser.', error: 'Não foi possível entrar com o Google. Tente novamente.', wait: 'Muitas tentativas. Aguarde alguns minutos.' };
      if (q && msgs[q]) { err.textContent = msgs[q]; history.replaceState(null, '', location.pathname); }
      if (!google && !(s.login && s.login.dev)) err.textContent = 'O login com Google ainda não foi configurado pelo administrador.';
      const kids = [logo(), h('h1', { text: 'Bem-vindo à Siart' }), h('p', { class: 'sub', text: 'Entre para conversar, criar projetos e escolher o plano ideal para você.' }), g, err];
      if (s.login && s.login.dev) {
        const em = h('input', { type: 'email', placeholder: 'e-mail de teste', 'aria-label': 'E-mail de teste' });
        const f = h('form', { class: 'dev-login', onsubmit: async (e) => { e.preventDefault(); try { await api('/api/dev-login', { method: 'POST', body: JSON.stringify({ email: em.value }) }); location.reload(); } catch (x) { err.textContent = x.message; } } }, em, h('button', { type: 'submit', text: 'Entrar (teste)' }));
        kids.push(f);
      }
      kids.push(h('p', { class: 'auth-legal' }, 'Ao continuar, você concorda com os ', h('a', { href: '/legal/termos.html', target: '_blank', rel: 'noopener', text: 'Termos de Serviço' }), ' e a ', h('a', { href: '/legal/privacidade.html', target: '_blank', rel: 'noopener', text: 'Política de Privacidade' }), '.'));
      loginEl = h('section', { class: 'auth-screen', id: 'auth-login', 'aria-label': 'Entrar' }, canvas, h('div', { class: 'auth-fade' }), h('div', { class: 'auth-card' }, kids));
      document.body.append(loginEl);
      stopPuzzle = startPuzzle(canvas);
    }
    loginEl.hidden = false;
  }
  function hideLogin() { if (loginEl) { loginEl.hidden = true; if (stopPuzzle) { stopPuzzle(); stopPuzzle = null; loginEl.remove(); loginEl = null; } } }
  SiartAuth.showLogin = showLogin;

  // ================= Planos =================
  let plansEl = null;
  const FEATURES = {
    free: ['Modelos Moyenne e Basse', 'Chat, projetos, prévia e exportação', 'Instruções personalizadas e voz'],
    pro: ['Tudo do Free', 'Libera o Absoluty GTI: raciocínio alto para tarefas técnicas e complexas'],
    super: ['Tudo do Pro', 'Libera o Elysium: o nível mais alto da Siart, com doutrina de engenharia e design de classe mundial'],
    ultra: ['Tudo do Super', 'Libera o Siart Code: trabalha por você e mexe no seu GitHub (branch, commits e Pull Request)', 'Mais tokens por resposta e conversas mais longas'],
  };
  const TAGS = { free: 'Para começar e experimentar.', pro: 'Para quem quer mais capacidade no dia a dia.', super: 'Para criar com o nível máximo.', ultra: 'Para delegar o trabalho de engenharia.' };
  function stopPoll() { if (st.poll) { clearInterval(st.poll); st.poll = null; } }
  function msg(text, bad) { const m = $('plans-msg'); if (m) { m.textContent = text || ''; m.classList.toggle('err', Boolean(bad)); } }
  function renderPlans() {
    const box = $('plan-grid'); if (!box) return;
    const pr = (st.status && st.status.pricing) || { prices: {}, checkout: {} }, acct = st.account || {};
    box.textContent = '';
    for (const id of ['free', 'pro', 'super', 'ultra']) {
      const p = (pr.prices && pr.prices[id]) || { monthly: 0, yearly: 0 };
      const yearly = st.period === 'yearly', amount = yearly ? p.yearly : p.monthly;
      const current = !st.pick && acct.plan === id && (id === 'free' || acct.period === st.period);
      const save = id !== 'free' && p.monthly ? Math.round((1 - p.yearly / (p.monthly * 12)) * 100) : 0;
      const cta = h('button', { class: 'cta', type: 'button', text: current ? 'Seu plano atual' : (id === 'free' ? 'Continuar no Free' : 'Assinar ' + PLAN_NAMES[id]), disabled: current,
        onclick: (e) => { e.stopPropagation(); choose(id); } });
      const card = h('article', { class: 'plan' + (st.selected === id ? ' sel' : ''), 'data-plan': id, tabindex: '0', onclick: () => { st.selected = id; renderPlans(); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); st.selected = id; renderPlans(); } } },
        id === 'pro' ? h('span', { class: 'badge', text: 'Recomendado' }) : null,
        h('h2', { text: PLAN_NAMES[id] }), h('p', { class: 'tag', text: TAGS[id] }),
        h('div', { class: 'price' }, h('b', { text: id === 'free' ? 'Grátis' : brl(amount) }), id === 'free' ? null : h('span', { text: yearly ? '/ano' : '/mês' })),
        h('div', { class: 'eq', text: id !== 'free' && yearly ? `≈ ${brl(amount / 12)}/mês · economize ${save}%` : '' }),
        h('ul', {}, FEATURES[id].map((t) => h('li', { text: t }))), cta);
      box.append(card);
    }
    const sel = box.querySelector('.plan.sel'); if (sel && window.matchMedia('(max-width: 900px)').matches) sel.scrollIntoView({ inline: 'center', block: 'nearest' });
  }
  function showPlans(opts = {}) {
    if (!st.account) return;
    st.pick = Boolean(opts.forced);
    st.selected = opts.need && opts.need !== 'free' ? opts.need : (st.account.plan !== 'free' ? st.account.plan : 'pro');
    if (!plansEl) {
      const bm = h('button', { type: 'button', 'aria-pressed': 'true', text: 'Mensal', onclick: () => { st.period = 'monthly'; sync(); } });
      const by = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { st.period = 'yearly'; sync(); } }, 'Anual', h('span', { class: 'save', text: 'até −70%' }));
      const sync = () => { bm.setAttribute('aria-pressed', String(st.period === 'monthly')); by.setAttribute('aria-pressed', String(st.period === 'yearly')); renderPlans(); };
      plansEl = h('section', { class: 'auth-screen plans-screen', id: 'auth-plans', 'aria-label': 'Escolha seu plano' },
        h('div', { class: 'plans-wrap' },
          h('button', { class: 'plans-close', type: 'button', 'aria-label': 'Fechar', text: '×', onclick: () => hidePlans() }),
          h('header', { class: 'plans-head' }, logo(), h('h1', { text: 'Escolha seu plano' }), h('p', { text: 'Você pode mudar ou cancelar quando quiser.' })),
          h('div', { class: 'billing', role: 'group', 'aria-label': 'Cobrança' }, bm, by),
          h('div', { class: 'plan-grid', id: 'plan-grid' }),
          h('p', { class: 'plans-msg', id: 'plans-msg', role: 'status' }),
          h('p', { class: 'plans-foot' }, 'Pagamento seguro pela Kiwify. Reembolso em até 7 dias.', h('br'), h('a', { href: '/legal/reembolso.html', target: '_blank', rel: 'noopener', text: 'Política de Reembolso' }), ' · ', h('a', { href: '/legal/cancelamento.html', target: '_blank', rel: 'noopener', text: 'Cancelamento' }), ' · ', h('a', { href: '/legal/termos.html', target: '_blank', rel: 'noopener', text: 'Termos' }))));
      document.body.append(plansEl);
    }
    plansEl.querySelector('.plans-close').hidden = st.pick;
    plansEl.hidden = false; msg('');
    renderPlans();
  }
  function hidePlans() { stopPoll(); if (plansEl) plansEl.hidden = true; }
  SiartAuth.showPlans = showPlans;
  async function choose(plan) {
    msg('');
    try {
      if (plan === 'free') { await api('/api/plan/choose', { method: 'POST', body: JSON.stringify({ plan: 'free' }) }); st.pick = false; hidePlans(); refresh(); return; }
      const r = await api('/api/plan/choose', { method: 'POST', body: JSON.stringify({ plan, period: st.period }) });
      const w = window.open(r.url, '_blank', 'noopener'); if (!w) location.href = r.url;
      msg('Finalize o pagamento na aba da Kiwify. Assim que for confirmado, o plano é liberado aqui automaticamente.');
      stopPoll(); const t0 = Date.now(), before = (st.account && st.account.plan) || 'free';
      st.poll = setInterval(async () => {
        if (Date.now() - t0 > 15 * 60_000) return stopPoll();
        try { const s = await (await fetch('/api/status', { credentials: 'same-origin' })).json(); if (s.account && RANK[s.account.plan] > RANK[before]) { stopPoll(); toast(`Plano ${PLAN_NAMES[s.account.plan]} ativado!`); setTimeout(() => location.reload(), 1200); } } catch { /* tenta de novo */ }
      }, 5000);
    } catch (e) { msg(e.message, true); }
  }
  function refresh() { return fetch('/api/status', { credentials: 'same-origin' }).then((r) => r.json()).then((s) => onStatus(s)); }

  let toastEl = null;
  function toast(text) { if (!toastEl) { toastEl = h('div', { class: 'toast', role: 'status' }); document.body.append(toastEl); } toastEl.textContent = text; toastEl.classList.add('show'); setTimeout(() => toastEl.classList.remove('show'), 3500); }

  // ================= Status =================
  function onStatus(s) {
    st.status = s; SiartAuth.active = Boolean(s.accounts);
    const link = $('supplier-link'); if (link && s.supplierUrl) link.href = s.supplierUrl;
    const mail = $('support-mail'); if (mail && s.supportEmail) { mail.href = 'mailto:' + s.supportEmail; mail.textContent = s.supportEmail; }
    if (!s.accounts) return;
    if (s.locked || !s.account) { st.account = null; showLogin(s); return; }
    st.account = s.account; hideLogin();
    if (s.needsPlanPick && !st.pickShown) { st.pickShown = true; showPlans({ forced: true }); }
    if (plansEl && !plansEl.hidden) renderPlans();
    fillSettings();
  }
  window.addEventListener('siart:status', (e) => onStatus(e.detail || {}));
  window.addEventListener('siart:plans', (e) => showPlans({ need: e.detail && e.detail.need }));
  window.addEventListener('siart:auth', () => { if (SiartAuth.active) showLogin(); });
  $('open-plans')?.addEventListener('click', () => showPlans());

  // ================= Tema =================
  function applyTheme() {
    let t = 'dark'; try { t = localStorage.getItem('siart.theme') || 'dark'; } catch { /* ok */ }
    const dark = t === 'dark' || (t === 'system' && !window.matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#262624' : '#faf9f5');
    document.querySelectorAll('#theme-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === t)));
  }
  document.querySelectorAll('#theme-seg button').forEach((b) => b.addEventListener('click', () => { try { localStorage.setItem('siart.theme', b.dataset.themeChoice); } catch { /* ok */ } applyTheme(); }));
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', applyTheme);
  applyTheme();

  // ================= Configurações =================
  const tabs = { general: ['tab-general', 'pane-general'], legal: ['tab-legal', 'pane-legal'] };
  function openTab(k) { for (const [key, [t, p]] of Object.entries(tabs)) { $(t).setAttribute('aria-selected', String(key === k)); $(p).hidden = key !== k; } }
  Object.entries(tabs).forEach(([k, [t]]) => $(t)?.addEventListener('click', () => openTab(k)));
  $('open-preferences')?.addEventListener('click', () => { openTab('general'); applyTheme(); fillSettings(); });
  $('set-buy')?.addEventListener('click', () => { $('preferences').hidden = true; showPlans(); });

  function fillSettings() {
    const box = $('acct-box'); if (!box) return;
    const a = st.account; box.textContent = '';
    if (!a) { box.append(h('p', { class: 'set-note', text: 'Login por conta desativado neste servidor.' })); fillGithub(); return; }
    const av = h('div', { class: 'av', text: (a.name || a.email)[0].toUpperCase() });
    if (a.picture) { av.textContent = ''; av.style.backgroundImage = `url("${a.picture.replace(/"/g, '')}")`; }
    const until = a.plan !== 'free' && a.planUntil ? ` · ${a.canceled ? 'termina' : 'renova'} em ${new Date(a.planUntil).toLocaleDateString('pt-BR')}` : '';
    box.append(h('div', { class: 'acct' }, av, h('div', { class: 'who' }, h('b', { text: a.name || a.email }), h('span', { text: a.email + until }))), h('div', { class: 'row-btns' }, h('span', {}, 'Plano atual', h('span', { class: 'plan-pill', text: PLAN_NAMES[a.plan] })),
      h('button', { class: 'btn-sm', type: 'button', text: 'Ver planos', onclick: () => { $('preferences').hidden = true; showPlans(); } }),
      h('button', { class: 'btn-sm', type: 'button', text: 'Sair', onclick: async () => { try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch { /* sai mesmo assim */ } location.reload(); } })));
    fillGithub();
  }
  function fillGithub() {
    const box = $('gh-box'); if (!box) return; box.textContent = '';
    const a = st.account;
    if (!a || a.plan !== 'ultra') { box.append(h('p', { class: 'set-note', text: 'O Siart Code trabalha no seu GitHub e faz parte do plano Ultra.' }), h('div', { class: 'row-btns' }, h('button', { class: 'btn-sm', type: 'button', text: 'Conhecer o Ultra', onclick: () => { $('preferences').hidden = true; showPlans({ need: 'ultra' }); } }))); return; }
    if (a.github) { box.append(h('p', { class: 'set-ok', text: 'Conectado como @' + a.github.login }), h('div', { class: 'row-btns' }, h('button', { class: 'btn-sm danger', type: 'button', text: 'Desconectar', onclick: async () => { await api('/api/github', { method: 'DELETE' }).catch(() => {}); refresh(); } }))); return; }
    const tok = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Token de acesso pessoal do GitHub', 'aria-label': 'Token do GitHub', onkeydown: (e) => { if (e.key === 'Enter') e.preventDefault(); } });
    const out = h('p', { class: 'set-note' });
    box.append(tok, h('div', { class: 'row-btns' }, h('button', { class: 'btn-sm primary', type: 'button', text: 'Conectar', onclick: async () => { out.className = 'set-note'; try { const r = await api('/api/github', { method: 'POST', body: JSON.stringify({ token: tok.value }) }); tok.value = ''; out.textContent = 'Conectado como @' + r.login; refresh(); } catch (e) { out.className = 'set-note set-bad'; out.textContent = e.message; } } })),
      h('p', { class: 'set-note', text: 'No GitHub: Settings › Developer settings › Fine-grained tokens. Dê permissão de leitura e escrita em "Contents" e "Pull requests" só nos repositórios que quiser liberar. O token fica guardado criptografado e o Siart Code nunca grava direto na branch principal.' }), out);
  }
  // Suporte
  $('support-send')?.addEventListener('click', async () => {
    const out = $('support-status'); out.className = 'set-note';
    try { await api('/api/support', { method: 'POST', body: JSON.stringify({ subject: $('support-subject').value, message: $('support-msg').value }) }); out.className = 'set-note set-ok'; out.textContent = 'Pedido enviado! Responderemos no e-mail da sua conta.'; $('support-subject').value = ''; $('support-msg').value = ''; }
    catch (e) { out.className = 'set-note set-bad'; out.textContent = e.status === 401 ? 'Entre na sua conta para solicitar suporte ou escreva para o e-mail abaixo.' : e.message; }
  });
  ['support-subject'].forEach((id) => $(id)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }));

  // ================= Cookies =================
  let bar = null;
  function cookieBar(force) {
    let c = null; try { c = localStorage.getItem('siart.cookies'); } catch { /* ok */ }
    if (c && !force) return;
    if (!bar) {
      const save = (v) => { try { localStorage.setItem('siart.cookies', v); } catch { /* ok */ } bar.hidden = true; };
      bar = h('div', { class: 'cookie-bar', role: 'dialog', 'aria-label': 'Cookies' },
        h('div', {}, 'Usamos cookies essenciais (login e segurança) e o armazenamento do navegador para guardar tema, instruções e conversas. Não usamos cookies de publicidade. ', h('a', { href: '/legal/cookies.html', target: '_blank', rel: 'noopener', text: 'Saiba mais' }), '.'),
        h('div', { class: 'acts' }, h('button', { class: 'ok', type: 'button', text: 'Aceitar', onclick: () => save('all') }), h('button', { type: 'button', text: 'Só essenciais', onclick: () => save('essential') })));
      document.body.append(bar);
    }
    bar.hidden = false;
  }
  $('manage-cookies')?.addEventListener('click', () => { $('preferences').hidden = true; cookieBar(true); });
  setTimeout(() => cookieBar(false), 700);
})();
