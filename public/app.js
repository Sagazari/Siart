'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const el = { sidebar: $('sidebar'), scrim: $('scrim'), list: $('chat-list'), title: $('title'), banner: $('banner'),
    messages: $('messages'), form: $('composer'), input: $('input'), send: $('send'), voice: $('voice'), menu: $('menu'), newChat: $('new-chat'),
    attach: $('attach'), attachmentInput: $('attachment-input'), attachmentList: $('attachment-list'), chatSearch: $('chat-search') };
  const ui = { tiers: $('tiers'), tierHint: $('tier-hint'), modelToggle: $('model-toggle'), modelPanel: $('model-panel'), notice: $('notice'), count: $('conv-count'), limitNote: $('limit-note'), limitText: $('limit-text'), limitNew: $('limit-new') };
  const STORE = 'siart.v1';
  const INSTRUCTIONS_KEY = 'siart.custom-instructions.v1';
  const preferences = { root: $('preferences'), form: $('preferences-form'), input: $('custom-instructions'), status: $('preferences-status'), voice: $('voice-select'), voiceTest: $('voice-test'), voiceHint: $('voice-hint') };
  let customInstructions = '';
  try { customInstructions = localStorage.getItem(INSTRUCTIONS_KEY) || ''; } catch { /* storage unavailable */ }
  const SUGGESTIONS = [
    'Explique um assunto passo a passo',
    'Crie um resumo e um quiz para estudar',
    'Monte um plano de estudos',
    'Crie um site profissional',
  ];

  const _unusedReason = { rate_limit: 'atingiu o limite de uso', unavailable: 'está indisponível', auth: 'não aceitou a chave', timeout: 'demorou demais', model_unavailable: 'não tem esse modelo', billing: 'está sem créditos ou faturamento ativo', rejected: 'rejeitou a requisição (verifique modelo e parâmetros)', empty: 'não respondeu' };
  let tiers = [];
  let tierId = null;
  try { tierId = localStorage.getItem('siart.tier'); } catch { /* sem armazenamento */ }
  let limits = { maxConversations: 30, maxMessages: 40 };
  const seenChats = new Set();
  let noticeTimer = null;

  let state = load();
  let streaming = false;
  let controller = null;
  const replyChatIds = new WeakMap();
  let voiceActive = false;
  let recognition = null;
  let voiceSpeaking = false;
  let voiceRestartTimer = null;
  let voicePermissionStream = null;
  let pendingAttachments = [];

  // ---------- Persistência (localStorage deste navegador) ----------
  // Com login por conta, cada conta tem a própria chave local e também uma cópia no servidor.
  let acct = null;
  const storeKey = () => (acct ? STORE + ':' + acct.email : STORE);
  function load(key = STORE) {
    try {
      const s = JSON.parse(localStorage.getItem(key));
      if (s && Array.isArray(s.chats)) return { deleted: {}, ...s };
    } catch { /* armazenamento indisponível ou corrompido */ }
    return { chats: [], activeId: null, deleted: {} };
  }
  function save() { persistLocal(); scheduleSync(); }
  function persistLocal() {
    const write = () => { try { localStorage.setItem(storeKey(), JSON.stringify(state)); return true; } catch { return false; } };
    if (write()) return;
    // Cota cheia: libera espaço tirando as imagens das mensagens mais antigas (a mais recente é mantida).
    const act = state.chats.find((c) => c.id === state.activeId) || null;
    const hasImg = (m) => (m.attachments || []).some((a) => a.dataUrl);
    const newest = act ? [...act.messages].reverse().find(hasImg) : null;
    const old = [];
    state.chats.forEach((c) => c.messages.forEach((m) => { if (hasImg(m) && m !== newest) old.push({ c, m }); }));
    old.sort((a, b) => (a.c.updatedAt || 0) - (b.c.updatedAt || 0));
    for (const { m } of old) { m.attachments.forEach((a) => { a.dataUrl = null; }); if (write()) return; }
  }
  const active = () => state.chats.find((c) => c.id === state.activeId) || null;
  const forget = (id) => { (state.deleted ||= {})[id] = Date.now(); }; // lápide: impede a conversa excluída de voltar pela sincronização

  // ---------- Sincronização das conversas com a conta (servidor) ----------
  let syncTimer = null;
  let syncReady = false;
  const isWorking = (c) => c.messages.some((m) => m.role === 'assistant' && m.working);
  const syncPayload = () => ({
    activeId: state.activeId, deleted: state.deleted || {},
    chats: state.chats.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, messages: c.messages.filter((m) => !m.working).map((m) => ({ ...m, attachments: (m.attachments || []).map((a) => ({ name: a.name, type: a.type })) })) })),
  });
  async function pushNow() {
    clearTimeout(syncTimer); syncTimer = null;
    if (!acct || !syncReady || streaming) return;
    try { await fetch('/api/chats', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(syncPayload()) }); } catch { /* sem rede: tenta no próximo salvamento */ }
  }
  function scheduleSync() { if (!acct || !syncReady) return; clearTimeout(syncTimer); syncTimer = setTimeout(pushNow, 1500); }
  function mergeServer(s) {
    const dead = { ...(s.deleted || {}) };
    for (const [id, ts] of Object.entries(state.deleted || {})) if (ts > (dead[id] || 0)) dead[id] = ts;
    state.deleted = dead;
    const byId = new Map(state.chats.map((c) => [c.id, c]));
    for (const sc of s.chats || []) {
      if ((dead[sc.id] || 0) >= (sc.updatedAt || 0)) continue;
      const lc = byId.get(sc.id);
      if (!lc) state.chats.push(sc);
      else if ((sc.updatedAt || 0) > (lc.updatedAt || 0) && !isWorking(lc)) Object.assign(lc, { title: sc.title, updatedAt: sc.updatedAt, messages: sc.messages });
    }
    state.chats = state.chats.filter((c) => isWorking(c) || (dead[c.id] || 0) < (c.updatedAt || 0));
    if (!state.chats.some((c) => c.id === state.activeId)) state.activeId = (s.activeId && state.chats.some((c) => c.id === s.activeId)) ? s.activeId : null;
  }
  async function adoptAccount(account) {
    const same = acct && acct.email === account.email;
    acct = account;
    fillNickname();
    const note = $('side-note'); if (note) note.textContent = 'Suas conversas ficam salvas na sua conta.';
    if (same) return;
    syncReady = false;
    let next = load(storeKey());
    if (!next.chats.length) { // conversas de antes das contas passam para a primeira conta que entra neste navegador
      const legacy = load(STORE);
      if (legacy.chats.length) { next = legacy; try { localStorage.removeItem(STORE); } catch { /* ok */ } }
    }
    if (!streaming) state = next;
    renderAll();
    try { const r = await fetch('/api/chats', { credentials: 'same-origin' }); if (r.ok) mergeServer(await r.json()); } catch { /* offline: segue com as conversas locais */ }
    syncReady = true;
    persistLocal(); pushNow(); renderAll();
  }
  window.addEventListener('siart:status', (e) => { const s = e.detail || {}; if (s.account) adoptAccount(s.account); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') pushNow(); });

  // ---------- Apelido: "Quer que eu te chame como?" ----------
  async function saveNickname(value) {
    const r = await fetch('/api/profile', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nickname: value }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Não foi possível salvar agora.');
    if (acct) acct.nickname = j.nickname || '';
    fillNickname();
    const c = active(); if (!c || !c.messages.length) renderMessages();
    return j.nickname || '';
  }
  function fillNickname() {
    const sec = $('nickname-sec'); if (!sec) return;
    sec.hidden = !acct;
    const input = $('nickname-input'); if (input && acct && document.activeElement !== input) input.value = acct.nickname || '';
  }
  $('nickname-save')?.addEventListener('click', async () => {
    const out = $('nickname-status'); out.className = 'set-note';
    try { const n = await saveNickname($('nickname-input').value); out.className = 'set-note set-ok'; out.textContent = n ? 'Pronto! Vou te chamar de ' + n + '.' : 'Apelido removido.'; }
    catch (err) { out.className = 'set-note set-bad'; out.textContent = err.message; }
  });
  $('nickname-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('nickname-save').click(); } });

  // Títulos curtos pelo assunto/intenção, não uma cópia crua da primeira mensagem.
  function subjectTitle(text, attachmentName = '') {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    const source = raw || attachmentName || 'Nova conversa';
    const clean = source.replace(/[.!?]+$/g, '').trim();
    const rules = [
      [/\b(site|website|p[aá]gina|landing page)\b/i, 'Criação de site'],
      [/\b(estud|prova|quiz|resumo|mat[eé]ria|aprender)\b/i, 'Estudos e aprendizagem'],
      [/\b(pesquis|fontes|refer[eê]ncias|artigo)\b/i, 'Pesquisa e referências'],
      [/\b(c[oó]digo|program|bug|erro|javascript|python|html|css|api)\b/i, 'Desenvolvimento de software'],
      [/\b(curr[ií]culo|portf[oó]lio|emprego|trabalho)\b/i, 'Carreira e portfólio'],
      [/\b(plano|planej|organiza|cronograma)\b/i, 'Planejamento'],
    ];
    for (const [pattern, title] of rules) if (pattern.test(clean)) return title;
    const words = clean.split(' ').filter(Boolean).slice(0, 5);
    const title = words.join(' ');
    return title.length > 42 ? title.slice(0, 39).trimEnd() + '…' : (title || 'Nova conversa');
  }

  // ---------- Markdown mínimo e seguro (tudo é escapado antes de virar HTML) ----------
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const inline = (s) => esc(s)
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img class="answer-image" src="$2" alt="$1" loading="lazy" referrerpolicy="no-referrer">')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>')
    .replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  function tableBlock(lines) {
    const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim());
    const head = cells(lines[0]);
    const body = lines.slice(2).filter((l) => l.includes('|')).map(cells);
    return '<div class="table-wrap"><table><thead><tr>' + head.map((x) => '<th>' + inline(x) + '</th>').join('') +
      '</tr></thead><tbody>' + body.map((r) => '<tr>' + head.map((_, i) => '<td>' + inline(r[i] || '') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  function blocks(text) {
    const lines = text.split('\n');
    const out = [];
    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      // Tabelas Markdown: cabeçalho + linha separadora + conteúdo.
      if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1]) && lines[i + 1].includes('|')) {
        const group = [line, lines[i + 1]]; i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) group.push(lines[i++]);
        out.push(tableBlock(group)); continue;
      }
      if (/^\s*[-*_]{3,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^\s*>\s?/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(inline(lines[i++].replace(/^\s*>\s?/, '')));
        out.push('<blockquote>' + quote.join('<br>') + '</blockquote>'); continue;
      }
      const heading = line.match(/^(#{1,3})\s+(.+)$/);
      if (heading) { const level = heading[1].length; out.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>'); i++; continue; }
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = []; while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*[-*+]\s+/, '')) + '</li>');
        out.push('<ul>' + items.join('') + '</ul>'); continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items = []; while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*\d+[.)]\s+/, '')) + '</li>');
        out.push('<ol>' + items.join('') + '</ol>'); continue;
      }
      const para = [line]; i++;
      while (i < lines.length && lines[i].trim() && !/^(#{1,3})\s+/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i]) && !/^\s*>/.test(lines[i])) para.push(lines[i++]);
      out.push('<p>' + para.map(inline).join('<br>') + '</p>');
    }
    return out.join('');
  }
  function codeBlock(lang, code) {
    return '<div class="rb"><div class="code"><div class="code-head"><span>' + esc(lang || 'texto') +
      '</span><button class="copy" type="button">Copiar</button></div><pre><code>' + esc(code) + '</code></pre></div></div>';
  }
  function md(src) {
    return src.split('```').map((part, i) => {
      if (i % 2 === 0) return blocks(part);
      const nl = part.indexOf('\n');
      const lang = nl >= 0 ? part.slice(0, nl).trim() : '';
      const code = nl >= 0 ? part.slice(nl + 1) : part;
      return codeBlock(lang, code.replace(/\n$/, ''));
    }).join('');
  }

  // ---------- Movimento: brilho contínuo e texto que sobe do chão ----------
  const SHIMMER_MS = 2200;
  const REVEAL_MS = 650;
  const stageSeen = new WeakMap();   // última etapa exibida por mensagem (fora do localStorage)
  const revealState = new WeakMap(); // instante em que cada palavra/bloco apareceu
  const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Todo elemento com brilho recebe a mesma fase (relógio global). Assim, quando a mensagem é
  // reconstruída por um evento do servidor, o brilho continua de onde estava em vez de recomeçar.
  function syncShimmer(root) {
    const phase = -((performance.now() % SHIMMER_MS) / 1000) + 's';
    root.querySelectorAll('.shimmer').forEach((n) => n.style.setProperty('--shimmer-delay', phase));
  }
  // Cada palavra nova entra recortada pela própria base e sobe de dentro dela. O atraso negativo
  // (--d) coloca palavras reconstruídas na fase certa da animação, então nada reinicia nem pisca.
  function applyReveal(root, key) {
    if (reducedMotion()) return;
    let st = revealState.get(key);
    if (!st) { st = { words: [], blocks: [] }; revealState.set(key, st); }
    const now = performance.now();
    root.querySelectorAll('.rb').forEach((block, i) => {
      if (st.blocks[i] === undefined) st.blocks[i] = now;
      const age = now - st.blocks[i];
      if (age < REVEAL_MS) { block.classList.add('young'); block.style.setProperty('--d', (-age) + 'ms'); }
    });
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('.rb, .rw')) || !n.nodeValue.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = []; for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    let k = 0, fresh = 0;
    for (const node of nodes) {
      const parts = node.nodeValue.split(/(\s+)/);
      let touched = false;
      const frag = document.createDocumentFragment();
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { frag.append(part); continue; }
        if (st.words[k] === undefined) st.words[k] = now + Math.min(fresh++, 18) * 16; // pequeno escalonamento dentro do mesmo lote
        const delay = st.words[k] - now; k++;
        if (-delay < REVEAL_MS) {
          const outer = document.createElement('span'); outer.className = 'rw';
          const inner = document.createElement('span'); inner.className = 'rwi'; inner.textContent = part;
          inner.style.setProperty('--d', delay + 'ms'); outer.append(inner); frag.append(outer); touched = true;
        } else frag.append(part);
      }
      if (touched) node.replaceWith(frag);
    }
  }
  // Ritmo de entrada: o servidor pode entregar a resposta em rajada (níveis com ferramentas seguram o texto
  // até saber se haverá chamadas). Aqui o texto é liberado em fluxo suave, palavra a palavra, e alcança o
  // servidor sem atraso artificial quando há muito acumulado.
  const pacer = new WeakMap();
  function pushDelta(reply, text) {
    let p = pacer.get(reply);
    if (!p) { p = { pending: '', running: false, waiters: [] }; pacer.set(reply, p); }
    p.pending += text;
    if (p.running) return;
    p.running = true;
    const tick = () => {
      if (!p.pending) { p.running = false; p.waiters.splice(0).forEach((r) => r()); return; }
      const want = Math.max(8, Math.ceil(p.pending.length / 36));
      const rest = p.pending.slice(want).search(/\s/);
      const cut = rest < 0 ? p.pending.length : want + rest + 1;
      reply.content += p.pending.slice(0, cut); p.pending = p.pending.slice(cut);
      queueStreamPaint(reply);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  function flushPacer(reply) {
    const p = pacer.get(reply);
    if (!p) return;
    reply.content += p.pending; p.pending = ''; p.running = false; p.waiters.splice(0).forEach((r) => r());
  }
  function drained(reply) {
    const p = pacer.get(reply);
    if (!p || !p.pending) return Promise.resolve();
    return new Promise((resolve) => { p.waiters.push(resolve); setTimeout(() => { flushPacer(reply); }, 5000); });
  }
  let streamQueued = false;
  function queueStreamPaint(reply) {
    if (streamQueued) return;
    streamQueued = true;
    requestAnimationFrame(() => {
      streamQueued = false;
      const chatId = replyChatIds.get(reply);
      if (chatId && state.activeId !== chatId) return;
      const chat = chatId ? state.chats.find((c) => c.id === chatId) : active();
      if (!chat || chat.messages[chat.messages.length - 1] !== reply) return;
      const bubble = el.messages.querySelector('.msg:last-child .bubble');
      if (!bubble) return;
      const nearBottom = el.messages.scrollHeight - el.messages.scrollTop - el.messages.clientHeight < 90;
      bubble.innerHTML = md(reply.content);
      applyReveal(bubble, reply);
      if (nearBottom) el.messages.scrollTop = el.messages.scrollHeight;
    });
  }

  // ---------- Mensagem de carregamento: etapa real, tempo decorrido e aviso em esperas longas ----------
  const startedAt = new WeakMap();
  let workTimer = null;
  const FILE_TOOLS = ['write_project_file', 'read_project_file', 'apply_file_patch'];
  const formatBytes = (n) => n < 1024 ? n + ' B' : (n / 1024).toFixed(1).replace('.', ',') + ' KB';
  function formatElapsed(secs) { const s = Math.floor(secs); return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + String(s % 60).padStart(2, '0') + ' s'; }
  function elapsedSeconds(m) { return (Date.now() - (startedAt.get(m) || Date.now())) / 1000; }
  function computeStage(m) {
    const running = [...(m.activities || [])].reverse().find((a) => a.status === 'running');
    if (running) return running.label;
    if (m.content) return 'Escrevendo a resposta…';
    if (m.activities && m.activities.length) return 'Conferindo os resultados…';
    const secs = elapsedSeconds(m);
    if (secs < 3) return 'Analisando sua solicitação…';
    if (secs < 8) return 'Organizando as ideias…';
    if (secs < 20) return 'Elaborando a resposta…';
    if (secs < 45) return 'Está demorando um pouco mais que o normal…';
    return 'Ainda trabalhando. Você pode parar quando quiser.';
  }
  function tickWork(reply) {
    if (!reply.working) return;
    const next = computeStage(reply);
    if (next !== reply.stage) { reply.stage = next; refreshLast(reply); return; }
    const secs = elapsedSeconds(reply);
    if (secs < 5) return;
    const chatId = replyChatIds.get(reply);
    if (chatId && state.activeId !== chatId) { if (Math.floor(secs) % 5 === 0) renderList(); return; }
    const node = el.messages.querySelector('.msg:last-child .work-time');
    if (node) node.textContent = formatElapsed(secs); else refreshLast(reply);
  }
  function startWorkTicker(reply) { stopWorkTicker(); startedAt.set(reply, Date.now()); workTimer = setInterval(() => tickWork(reply), 1000); }
  function stopWorkTicker() { clearInterval(workTimer); workTimer = null; }
  // O modelo começou a montar uma ferramenta (por exemplo, um arquivo grande): mostra já o nome e o tamanho gerado.
  function onToolPreparing(reply, data) {
    (reply.activities ||= []);
    const verb = TOOL_LABEL[data.tool] || 'Executando uma etapa da tarefa';
    const label = FILE_TOOLS.includes(data.tool) && data.path ? verb + ' ' + data.path : verb;
    let a = reply.activities.find((x) => x.preparing && x.tool === data.tool && (!x.path || !data.path || x.path === data.path))
      || (data.path && reply.activities.find((x) => x.tool === data.tool && x.path === data.path));
    if (!a) { a = { key: data.tool + '|' + (data.path || ''), tool: data.tool, path: data.path || '', id: null, callIds: [], label, detail: '', status: 'running', preparing: true }; reply.activities.push(a); }
    a.status = 'running'; a.preparing = true; a.label = label; a.path = data.path || a.path;
    a.detail = data.bytes > 600 ? formatBytes(data.bytes) + ' gerados' : '';
    reply.stage = label;
    refreshLast(reply);
  }
  const TOOL_LABEL = {
    list_project_files: 'Mapeando a estrutura do projeto', review_website: 'Revisando o site antes da entrega', read_project_file: 'Analisando arquivo',
    write_project_file: 'Construindo arquivo', apply_file_patch: 'Refinando implementação',
    create_project_directory: 'Organizando diretórios', rename_project_file: 'Reorganizando arquivos',
    generate_pdf: 'Preparando documento',
  };
  function initialWorkStage() { return 'Analisando sua solicitação…'; }
  const STATUS_TEXT = { running: 'em andamento', done: 'concluído', failed: 'falhou', cancelled: 'cancelado' };

  // ---------- Renderização ----------
  function renderList() {
    el.list.textContent = '';
    [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt).filter((c) => !el.chatSearch?.value || c.title.toLowerCase().includes(el.chatSearch.value.toLowerCase()) || c.messages.some(m => (m.content || '').toLowerCase().includes(el.chatSearch.value.toLowerCase()))).forEach((c) => {
      const row = document.createElement('div');
      row.className = 'chat-item' + (c.id === state.activeId ? ' active' : '') + (seenChats.has(c.id) ? '' : ' enter');
      seenChats.add(c.id);
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'chat-open';
      const title = document.createElement('span'); title.className = 'chat-title'; title.textContent = c.title; open.append(title);
      const isWorking = c.messages.some((m) => m.role === 'assistant' && m.working);
      if (isWorking && c.id !== state.activeId) {
        const status = document.createElement('span'); status.className = 'chat-background-status';
        status.innerHTML = '<span class="chat-background-dot"></span>Respondendo em segundo plano'; open.append(status);
      }
      open.addEventListener('click', () => { state.activeId = c.id; save(); renderAll(); closeSidebar(); });
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'chat-del'; del.setAttribute('aria-label', 'Excluir conversa: ' + c.title);
      del.innerHTML = '<svg class="ico"><use href="#i-trash"/></svg>';
      del.addEventListener('click', () => {
        if (isWorking || !confirm('Excluir esta conversa? Essa ação não pode ser desfeita.')) return;
        forget(c.id);
        state.chats = state.chats.filter((x) => x.id !== c.id);
        if (state.activeId === c.id) state.activeId = null;
        save(); renderAll();
      });
      row.append(open, del);
      el.list.append(row);
    });
  }

  function markNew(node, obj) { if (!obj.shown) { node.classList.add('new'); obj.shown = true; } }

  function messageNode(m, live, enter) {
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + m.role + (live ? ' streaming' : '') + (enter ? ' enter' : '');
    if ((live && m.working) || (m.activities && m.activities.length)) {
      const status = document.createElement('div'); status.className = 'work-status' + (live && m.working ? ' is-running' : '');
      const head = document.createElement('div'); head.className = 'work-head';
      if (live && m.working) {
        head.innerHTML = '<svg class="logo moon-spin" viewBox="0 0 32 32" aria-hidden="true"><use href="#moon"/></svg>';
        // O texto só "sobe do chão" quando a etapa muda; em re-renderizações da mesma etapa ele permanece parado.
        const changed = stageSeen.get(m) !== m.stage; stageSeen.set(m, m.stage);
        const clip = document.createElement('span'); clip.className = 'work-clip';
        const label = document.createElement('span'); label.className = 'work-current shimmer' + (changed ? ' emerge' : '');
        label.textContent = m.stage || 'Analisando sua solicitação…';
        clip.append(label); head.append(clip);
        if (elapsedSeconds(m) >= 5) { const time = document.createElement('span'); time.className = 'work-time'; time.textContent = formatElapsed(elapsedSeconds(m)); head.append(time); }
      } else {
        if (m.completed) {
          const done = document.createElement('span'); done.className = 'work-done-icon'; done.setAttribute('aria-label', 'Concluído'); done.textContent = '✓'; head.append(done);
        }
        const label = document.createElement('span'); label.className = 'work-current is-done'; label.textContent = m.completed ? 'Concluído' : 'Etapas executadas';
        head.append(label);
      }
      status.append(head);
      if (m.activities && m.activities.length) {
        const list = document.createElement('ul'); list.className = 'activity';
        const acts = (live && m.working) ? m.activities : m.activities.filter((a, i) => !(a.status === 'failed' && a.tool && m.activities.slice(i + 1).some((b) => b.tool === a.tool && b.status === 'done')));
        acts.forEach((a) => {
          const item = document.createElement('li');
          const mark = document.createElement('span'); mark.className = 'st ' + a.status;
          mark.setAttribute('aria-label', a.status === 'running' ? 'Em andamento' : a.status === 'failed' ? 'Falhou' : 'Concluído');
          mark.textContent = a.status === 'running' ? '' : a.status === 'failed' ? '!' : '✓';
          const label = document.createElement('span'); label.className = 'activity-label' + (a.status === 'running' ? ' is-running shimmer' : ''); label.textContent = a.label;
          item.append(mark, label);
          if (a.detail) { const detail = document.createElement('code'); detail.textContent = a.detail; item.append(detail); }
          list.append(item);
        });
        status.append(list);
      }
      wrap.append(status);
    }
    // Arquivos realmente gravados no workspace viram cartões com ações concretas.
    (m.artifacts || []).forEach((artifact) => {
      const card = document.createElement('section'); card.className = 'artifact-card';
      const filename = artifact.path.split('/').pop();
      const kind = window.SiartFileKind ? window.SiartFileKind(artifact.path) : { id: 'file', label: 'ARQ', tone: '#a3acb9', icon: 'f-file' };
      card.style.setProperty('--tone', kind.tone); card.dataset.kind = kind.id;
      const icon = document.createElement('span'); icon.className = 'artifact-icon'; icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = '<svg class="ico"><use href="#' + kind.icon + '"/></svg>';
      const info = document.createElement('div'); info.className = 'artifact-info';
      const name = document.createElement('strong'); name.textContent = filename;
      const path = document.createElement('span'); path.textContent = kind.label + ' · ' + (artifact.path === filename ? 'Arquivo do projeto' : artifact.path);
      info.append(name, path);
      const actions = document.createElement('div'); actions.className = 'artifact-actions';
      const download = document.createElement('a'); download.className = 'artifact-btn primary';
      download.href = '/api/download?path=' + encodeURIComponent(artifact.path);
      download.setAttribute('download', artifact.path.split('/').pop()); download.textContent = 'Baixar arquivo';
      actions.append(download);
      if (artifact.kind === 'html') {
        const preview = document.createElement('button'); preview.type = 'button'; preview.className = 'artifact-btn';
        preview.textContent = 'Ver prévia';
        preview.addEventListener('click', () => window.SiartProject?.openPreview(artifact.path));
        actions.append(preview);
      }
      card.append(icon, info, actions); wrap.append(card);
    });
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (m.role === 'user') {
      bubble.textContent = m.content || '';
      (m.attachments || []).forEach((a) => {
        if (a.dataUrl && a.type && a.type.startsWith('image/')) {
          const img = document.createElement('img'); img.className = 'user-image'; img.src = a.dataUrl; img.alt = a.name || 'Imagem enviada'; img.loading = 'lazy'; bubble.append(img);
        } else {
          const tag = document.createElement('div'); tag.className = 'user-file'; tag.textContent = '▤ ' + (a.name || 'Arquivo'); bubble.append(tag);
        }
      });
    }
    else if (live && !m.content && true) {
      bubble.textContent = ''; // sem animação duplicada de três pontos; o status da Lua já indica atividade
    } else { bubble.innerHTML = md(m.content); if (live) applyReveal(bubble, m); }
    wrap.append(bubble);
    if (m.role === 'assistant' && m.ui && m.ui.length && window.SiartGenUI) {
      m.ui.forEach((c) => wrap.append(window.SiartGenUI.render(c, { onChange: () => { const chat = state.chats.find((x) => x.messages.includes(m)); if (chat) chat.updatedAt = Date.now(); save(); } })));
    }
    if (m.role === 'assistant' && m.uiErrors && !live) {
      const note = document.createElement('div'); note.className = 'ui-note';
      const msg = document.createElement('span'); msg.textContent = 'Não consegui montar ' + (m.uiErrors > 1 ? 'alguns componentes' : 'um componente') + ' desta resposta. O texto acima está completo.'; note.append(msg);
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn-sm retry-btn'; retry.textContent = 'Tentar novamente'; note.append(retry);
      wrap.append(note);
    }
    if (m.role === 'assistant' && m.content && !live) { const actions = document.createElement('div'); actions.className = 'message-actions'; const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'message-action copy-answer'; copy.textContent = 'Copiar resposta'; copy.dataset.copy = 'answer'; actions.append(copy);
      if ('speechSynthesis' in window) { const listen = document.createElement('button'); listen.type = 'button'; listen.className = 'message-action listen-answer'; listen.setAttribute('aria-label', 'Ouvir a resposta'); listen.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-volume"/></svg><span>Ouvir</span>'; actions.append(listen); }
      wrap.append(actions); }
    if (m.stopped) { const s = document.createElement('div'); s.className = 'stopped'; s.textContent = 'Resposta interrompida.'; wrap.append(s); }
    if (m.error) {
      const e = document.createElement('div'); e.className = 'err'; const msg = document.createElement('span'); msg.textContent = m.error; e.append(msg);
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn-sm retry-btn'; retry.textContent = 'Tentar novamente'; e.append(retry);
      wrap.append(e);
    }
    syncShimmer(wrap);
    return wrap;
  }

  function renderMessages(animateFrom = Infinity) {
    const chat = active();
    el.messages.textContent = '';
    const col = document.createElement('div');
    col.className = 'col';
    if (!chat || chat.messages.length === 0) {
      col.innerHTML = '<div class="empty"><div class="logo-wrap"><svg class="logo"><use href="#moon"/></svg></div><h2>Como posso ajudar?</h2>' +
        '<p>Converse, aprenda, pesquise, planeje ou crie. Vamos começar pela sua ideia.</p><div class="chips"></div></div>';
      if (acct) {
        const title = col.querySelector('h2'), sub = col.querySelector('.empty p');
        if (acct.nickname) { title.textContent = 'Seja bem-vindo(a) ' + acct.nickname + '!'; sub.textContent = 'Como posso ajudar hoje? Converse, aprenda, pesquise, planeje ou crie.'; }
        else {
          const form = document.createElement('form'); form.className = 'name-form';
          const label = document.createElement('label'); label.setAttribute('for', 'name-ask'); label.textContent = 'Quer que eu te chame como?';
          const row = document.createElement('div'); row.className = 'name-row';
          const input = document.createElement('input'); input.id = 'name-ask'; input.type = 'text'; input.maxLength = 40; input.autocomplete = 'nickname'; input.placeholder = 'Seu nome ou apelido';
          const btn = document.createElement('button'); btn.type = 'submit'; btn.className = 'btn-sm primary'; btn.textContent = 'Salvar';
          const hint = document.createElement('p'); hint.className = 'name-hint'; hint.textContent = 'Assim a Siart te recebe pelo nome. Você muda isso quando quiser em Configurações.';
          row.append(input, btn); form.append(label, row, hint);
          form.addEventListener('submit', async (ev) => { ev.preventDefault(); if (!input.value.trim()) return; btn.disabled = true; try { await saveNickname(input.value); } catch (err) { hint.textContent = err.message; hint.classList.add('bad'); btn.disabled = false; } });
          sub.after(form);
        }
      }
      const chips = col.querySelector('.chips');
      SUGGESTIONS.forEach((t) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'chip'; b.textContent = t;
        b.addEventListener('click', () => { el.input.value = t; autosize(); el.input.focus(); });
        chips.append(b);
      });
    } else {
      chat.messages.forEach((m, i) => col.append(messageNode(m, m.role === 'assistant' && !!m.working, i >= animateFrom)));
    }
    el.messages.append(col);
    if (Number.isFinite(animateFrom)) el.messages.scrollTo({ top: el.messages.scrollHeight, behavior: 'smooth' });
    else el.messages.scrollTop = el.messages.scrollHeight;
  }

  // ---------- Limites e contadores ----------
  const usable = (c) => c.messages.filter((m) => m.content).length;
  function showNotice(text) {
    ui.notice.textContent = text;
    ui.notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { ui.notice.hidden = true; }, 7000);
  }
  function updateLimits() {
    const n = state.chats.length;
    ui.count.classList.toggle('full', n >= limits.maxConversations);
    ui.count.textContent = '';
    const a = document.createElement('span'); a.textContent = 'Conversas';
    const b = document.createElement('span'); b.textContent = n + ' de ' + limits.maxConversations;
    ui.count.append(a, b);

    const chat = active();
    const used = chat ? usable(chat) : 0;
    const full = used >= limits.maxMessages;
    const left = Math.ceil((limits.maxMessages - used) / 2);
    el.input.disabled = full;
    el.send.disabled = !streaming && full;
    ui.limitNote.hidden = !(chat && (full || left <= 3));
    ui.limitNew.hidden = !full;
    ui.limitText.textContent = full
      ? 'Esta conversa chegou ao limite de ' + limits.maxMessages + ' mensagens. Comece uma nova para continuar.'
      : 'Restam cerca de ' + left + ' trocas de mensagens nesta conversa.';
  }
  // Abre espaço para uma nova conversa quando o limite foi atingido (com confirmação).
  function makeRoom() {
    const oldest = [...state.chats].sort((x, y) => x.updatedAt - y.updatedAt)[0];
    if (!oldest) return true;
    if (!confirm('Você atingiu o limite de ' + limits.maxConversations + ' conversas. Excluir a mais antiga (“' + oldest.title + '”) para abrir uma nova?')) {
      showNotice('Limite de ' + limits.maxConversations + ' conversas atingido. Exclua uma conversa para abrir outra.');
      return false;
    }
    forget(oldest.id);
    state.chats = state.chats.filter((c) => c.id !== oldest.id);
    save();
    return true;
  }

  // ---------- Níveis de IA ----------
  function showTierHint() {
    const t = tiers.find((x) => x.id === tierId);
    ui.tierHint.textContent = t ? t.description : '';
  }
  function selectTier(id) {
    tierId = id;
    try { localStorage.setItem('siart.tier', id); } catch { /* ok */ }
    showTierHint();
    if (ui.modelToggle) { const selected = tiers.find((t) => t.id === tierId); ui.modelToggle.textContent = selected ? selected.name + '  ·  ▾' : 'Modelo  ·  ▾'; }
    if (ui.modelPanel) { ui.modelPanel.hidden = true; ui.modelToggle?.setAttribute('aria-expanded', 'false'); }
  }
  function renderTiers(defaultId) {
    const avail = tiers.filter((t) => t.available && !t.locked);
    if (!tiers.some((t) => t.id === tierId && t.available && !t.locked)) tierId = (avail.find((t) => t.id === defaultId) || avail[0] || {}).id || null;
    ui.tiers.textContent = '';
    tiers.forEach((t) => {
      const label = document.createElement('label');
      label.className = 'tier';
      if (!t.available) label.title = 'Nenhum provedor configurado para este nível';
      const input = document.createElement('input');
      input.type = 'radio'; input.name = 'tier'; input.value = t.id; input.checked = t.id === tierId && !t.locked; input.disabled = !t.available;
      if (t.locked) label.classList.add('locked');
      input.addEventListener('change', () => {
        if (t.locked) { input.checked = false; const cur = ui.tiers.querySelector('input[value="' + tierId + '"]'); if (cur) cur.checked = true; window.dispatchEvent(new CustomEvent('siart:plans', { detail: { need: t.plan } })); return; }
        selectTier(t.id);
      });
      const n = document.createElement('span'); n.className = 't-name'; n.textContent = t.name;
      const v = document.createElement('span'); v.className = 't-ver'; v.textContent = t.version;
      label.append(input, n, v);
      if (t.locked) { const lk = document.createElement('span'); lk.className = 't-lock'; lk.textContent = { pro: 'Pro', super: 'Super', ultra: 'Ultra' }[t.plan] || 'Plano'; label.append(lk); }
      ui.tiers.append(label);
    });
    showTierHint();
    if (ui.modelToggle) { const selected = tiers.find((t) => t.id === tierId); ui.modelToggle.textContent = selected ? selected.name + '  ·  ▾' : 'Modelo  ·  ▾'; }
  }

  function renderAll(animateFrom) {
    const chat = active();
    el.title.textContent = chat ? chat.title : 'Nova conversa';
    renderList();
    renderMessages(animateFrom);
    updateLimits();
  }

  function setStreaming(on) {
    streaming = on;
    el.send.classList.toggle('stop', on);
    el.send.setAttribute('aria-label', on ? 'Parar resposta' : 'Enviar mensagem');
    el.send.innerHTML = '<svg class="ico"><use href="' + (on ? '#i-stop' : '#i-send') + '"/></svg>';
  }

  function refreshLast(reply) {
    const chatId = replyChatIds.get(reply);
    if (chatId && state.activeId !== chatId) { renderList(); return; }
    const chat = chatId ? state.chats.find((c) => c.id === chatId) : active();
    if (!chat || chat.messages[chat.messages.length - 1] !== reply) return;
    const last = el.messages.querySelector('.msg:last-child');
    if (last) last.replaceWith(messageNode(reply, !!reply.working));
    else renderMessages();
    if (state.activeId === chat.id) el.messages.scrollTop = el.messages.scrollHeight;
  }

  // ---------- Envio e streaming (SSE via fetch) ----------
  async function readSSE(body, onEvent) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const dispatch = (block) => {
      let event = 'message', data = '';
      block.replace(/\r/g, '').split('\n').forEach((line) => {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trim();
      });
      if (data) {
        let payload;
        try { payload = JSON.parse(data); } catch { return; }
        onEvent(event, payload);
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, idx);
        const separator = buf.slice(idx).match(/^\r?\n\r?\n/)[0];
        buf = buf.slice(idx + separator.length);
        dispatch(block);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) dispatch(buf);
  }


  function renderPendingAttachments() {
    if (!el.attachmentList) return;
    el.attachmentList.textContent = '';
    el.attachmentList.hidden = pendingAttachments.length === 0;
    pendingAttachments.forEach((a, index) => {
      const item = document.createElement('div'); item.className = 'attachment-chip';
      if (a.dataUrl) { const img = document.createElement('img'); img.src = a.dataUrl; img.alt = ''; item.append(img); }
      const name = document.createElement('span'); name.textContent = a.name; item.append(name);
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Remover ' + a.name);
      remove.addEventListener('click', () => { pendingAttachments.splice(index, 1); renderPendingAttachments(); });
      item.append(remove); el.attachmentList.append(item);
    });
  }
  // Redimensiona e comprime a imagem antes de anexar: no máximo 1280 px e ~400 KB, com fundo branco
  // (PNG transparente não vira preto no JPEG). Mantém boa nitidez para a IA ler o conteúdo.
  const IMAGE_STEPS = [[1280, 0.84], [1280, 0.74], [1024, 0.74], [800, 0.72]];
  const IMAGE_MAX_CHARS = 420000;
  function imageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();   // data: URL (a política de segurança do site não permite blob:)
      reader.onerror = () => reject(new Error('Não foi possível ler ' + file.name));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Imagem inválida: ' + file.name));
        img.onload = () => {
          const w0 = img.naturalWidth || img.width || 1024, h0 = img.naturalHeight || img.height || 1024;
          let out = '';
          for (const [side, quality] of IMAGE_STEPS) {
            const scale = Math.min(1, side / Math.max(w0, h0));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(w0 * scale)); canvas.height = Math.max(1, Math.round(h0 * scale));
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            out = canvas.toDataURL('image/jpeg', quality);
            if (out.length <= IMAGE_MAX_CHARS) break;
          }
          resolve(out);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  const TEXT_EXT = new Set(['txt','md','csv','json','html','htm','css','js','mjs','ts','tsx','jsx','py','sql','xml','yml','yaml','toml','log']);
  async function addAttachments(fileList) {
    const files = [...fileList];
    if (pendingAttachments.length + files.length > 5) { showNotice('Envie até 5 arquivos por mensagem.'); return; }
    for (const file of files) {
      try {
        if (file.type.startsWith('image/')) {
          if (file.size > 12 * 1024 * 1024) throw new Error('A imagem deve ter até 12 MB.');
          const dataUrl = await imageToDataUrl(file);
          pendingAttachments.push({ name: file.name, type: 'image/jpeg', dataUrl });
        } else {
          const ext = (file.name.split('.').pop() || '').toLowerCase();
          if (!TEXT_EXT.has(ext)) throw new Error('Formato não suportado nesta versão. Use imagem ou arquivo de texto/código.');
          if (file.size > 300 * 1024) throw new Error('Arquivos de texto devem ter até 300 KB.');
          const content = await file.text();
          pendingAttachments.push({ name: file.name, type: file.type || 'text/plain', text: content.slice(0, 50000) });
        }
      } catch (err) { showNotice(err.message); }
    }
    renderPendingAttachments();
  }
  if (el.attach && el.attachmentInput) {
    el.attach.addEventListener('click', () => el.attachmentInput.click());
    el.attachmentInput.addEventListener('change', () => { addAttachments(el.attachmentInput.files); el.attachmentInput.value = ''; });
  }
  async function sendMessage(text, attachments = []) {
    if (streaming) return;
    let chat = active();
    if (!chat) {
      chat = { id: crypto.randomUUID(), title: 'Nova conversa', messages: [], updatedAt: Date.now() };
      state.chats.push(chat);
      state.activeId = chat.id;
    }
    const attachmentCopy = attachments.map((a) => ({ ...a }));
    const extraText = attachmentCopy.filter((a) => typeof a.text === 'string')
      .map((a) => '\n\n[Conteúdo do arquivo ' + a.name + ']\n' + a.text).join('');
    chat.messages.push({ role: 'user', content: text + extraText, attachments: attachmentCopy.map((a) => ({ name: a.name, type: a.type, dataUrl: a.dataUrl || null })) });
    if (chat.messages.length === 1) chat.title = subjectTitle(text, attachmentCopy[0]?.name || '');
    const reply = { role: 'assistant', content: '', working: true, stage: initialWorkStage() };
    replyChatIds.set(reply, chat.id);
    chat.messages.push(reply);
    chat.updatedAt = Date.now();
    save();
    setStreaming(true);
    startWorkTicker(reply);
    renderAll(chat.messages.length - 2);

    // Só mensagens com conteúdo vão ao servidor; o último item (resposta em branco) fica de fora.
    // Componentes anteriores vão como blocos siart-ui (com as marcações atuais), para a Siart poder atualizá-los quando pedirem.
    const withUi = (m) => (m.role === 'assistant' && m.ui && m.ui.length && window.SiartGenUI ? (m.content || '') + m.ui.map((c) => '\n\n```siart-ui\n' + JSON.stringify(window.SiartGenUI.snapshot(c)) + '\n```').join('') : m.content);
    const payload = chat.messages.slice(0, -1).filter((m) => m.content || (m.ui && m.ui.length) || (m.attachments && m.attachments.length)).map((m) => {
      const images = (m.attachments || []).filter((a) => a.dataUrl).map((a) => ({ type: 'image_url', image_url: { url: a.dataUrl } }));
      return { role: m.role, content: images.length ? [{ type: 'text', text: m.content || 'Analise a imagem enviada.' }, ...images] : withUi(m) };
    });
    controller = new AbortController();
    try {
      const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: payload, ...(tierId ? { tier: tierId } : {}), ...(customInstructions ? { instructions: customInstructions } : {}), ...(voiceActive ? { voice: true } : {}) }), signal: controller.signal });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        if (j.code === 'auth_required') window.dispatchEvent(new Event('siart:auth'));
        if (j.code === 'plan_required') window.dispatchEvent(new CustomEvent('siart:plans', { detail: { need: j.plan } }));
        throw new Error(j.error || 'Erro ' + res.status + ' ao enviar a mensagem.');
      }
      await readSSE(res.body, (event, data) => {
        if (event === 'task.started') { reply.working = true; reply.stage = 'Analisando sua solicitação…'; refreshLast(reply);
        } else if (event === 'task.completed') { reply.working = false; reply.completed = true;
        } else if (event === 'message.delta') {
          pushDelta(reply, data.text);
        } else if (event === 'model.selected' || event === 'model.fallback') {
          // Detalhes de provedores ficam só no log do servidor; a interface não os mostra.
        } else if (event === 'tool.preparing') {
          onToolPreparing(reply, data);
        } else if (event === 'tool.started') {
          reply.stage = TOOL_LABEL[data.tool] || 'Executando uma etapa da tarefa...';
          const actionLabel = ['write_project_file', 'read_project_file', 'apply_file_patch'].includes(data.tool) && data.path ? reply.stage + ' ' + data.path : reply.stage;
          const actionKey = data.tool + '|' + (data.path || '');
          (reply.activities ||= []);
          let activity = reply.activities.find((a) => a.preparing && a.tool === data.tool && (!a.path || a.path === (data.path || '')))
            || reply.activities.find((a) => a.key === actionKey);
          if (activity) {
            activity.status = 'running'; activity.detail = ''; activity.preparing = false; activity.key = actionKey; activity.label = actionLabel; activity.tool = data.tool;
            (activity.callIds ||= []).push(data.callId);
          } else {
            activity = { key: actionKey, tool: data.tool, id: data.callId, callIds: [data.callId], label: actionLabel, detail: '', status: 'running' };
            reply.activities.push(activity);
          }
          refreshLast(reply);
        } else if (event === 'tool.completed' || event === 'tool.failed') {
          const activity = (reply.activities || []).find((a) => a.id === data.callId || (a.callIds || []).includes(data.callId));
          if (activity) { activity.status = event === 'tool.failed' ? 'failed' : 'done'; if (event === 'tool.failed') activity.detail = data.message || activity.detail; }
          const running = [...(reply.activities || [])].reverse().find((a) => a.status === 'running');
          reply.stage = running ? running.label : (event === 'tool.failed' ? 'Ajustando a etapa que falhou…' : 'Conferindo os resultados…');
          if (event === 'tool.completed' && data.mutated && data.path && ['write_project_file', 'apply_file_patch', 'generate_pdf'].includes(data.tool)) {
            const ext = data.path.split('.').pop().toLowerCase();
            const kind = ext === 'pdf' ? 'pdf' : ['html', 'htm'].includes(ext) ? 'html' : 'file';
            (reply.artifacts ||= []);
            if (!reply.artifacts.some((a) => a.path === data.path)) reply.artifacts.push({ path: data.path, kind });
          }
          refreshLast(reply);
          if (event === 'tool.completed' && data.mutated && window.SiartProject) window.SiartProject.onMutation(data.path);
        } else if (event === 'ui.preparing') {
          reply.stage = 'Montando componente…'; refreshLast(reply);
        } else if (event === 'ui.component') {
          (reply.ui ||= []).push({ ...data.component, state: {} }); refreshLast(reply);
        } else if (event === 'ui.error') {
          reply.uiErrors = (reply.uiErrors || 0) + 1; refreshLast(reply);
        } else if (event === 'task.failed') {
          throw Object.assign(new Error(data.message || 'A resposta falhou.'), { isTaskError: true });
        }
      });
    } catch (e) {
      if (e.name === 'AbortError') reply.stopped = true;
      else reply.error = (e instanceof TypeError || /network|fetch failed|failed to fetch/i.test(e.message || '')) ? 'Falha de conexão. Confira sua internet e tente novamente.' : (e.message || 'Falha de conexão.');
    } finally {
      stopWorkTicker();
      if (reply.stopped || reply.error) flushPacer(reply); else await drained(reply);
      reply.activities = (reply.activities || []).filter((a) => !(a.preparing && a.status === 'running'));
      reply.working = false;
      controller = null;
      setStreaming(false);
      if (window.SiartProject) window.SiartProject.onChatEnd();
      if (!reply.content && !(reply.ui && reply.ui.length) && !reply.error && !reply.stopped) reply.error = 'A Siart não retornou conteúdo. Tente novamente.';
      chat.updatedAt = Date.now();
      save();
      renderAll();
      if (voiceActive && reply.content) speakVoice(reply.content);
      else if (voiceActive) restartListening();
      el.input.focus();
    }
  }

  // ---------- Siart Voice: reconhecimento e síntese nativos do navegador ----------
  function speechRecognitionConstructor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }
  function setVoiceState(state) {
    if (!el.voice) return;
    el.voice.dataset.state = state;
    const labels = { off: 'Iniciar conversa por voz', listening: 'Ouvindo você', speaking: 'A Siart está falando', unsupported: 'Voz não disponível neste navegador' };
    el.voice.setAttribute('aria-label', labels[state] || labels.off);
    el.voice.title = labels[state] || labels.off;
    el.voice.innerHTML = '<svg class="ico"><use href="#' + (state === 'listening' ? 'i-mic' : state === 'speaking' ? 'i-volume' : 'i-mic') + '"/></svg>';
  }
  function stopListening() {
    if (recognition) { try { recognition.onend = null; recognition.stop(); } catch {} recognition = null; }
    clearTimeout(voiceRestartTimer);
  }
  function restartListening() {
    if (!voiceActive || streaming || voiceSpeaking) return;
    clearTimeout(voiceRestartTimer);
    voiceRestartTimer = setTimeout(startListening, 450);
  }
  function startListening() {
    if (!voiceActive || streaming || voiceSpeaking || recognition) return;
    const SpeechRecognition = speechRecognitionConstructor();
    if (!SpeechRecognition) { setVoiceState('unsupported'); voiceActive = false; return; }
    const rec = new SpeechRecognition();
    recognition = rec;
    rec.lang = 'pt-BR';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onstart = () => setVoiceState('listening');
    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const phrase = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += phrase;
        else interim += phrase;
      }
      if (interim) { el.input.value = interim; autosize(); }
      if (finalText.trim()) {
        const spoken = finalText.trim();
        el.input.value = spoken;
        autosize();
        recognition = null;
        try { rec.stop(); } catch {}
        const current = active();
        if ((!current || usable(current) < limits.maxMessages) && !streaming) {
          el.input.value = '';
          autosize();
          sendMessage(spoken);
        } else restartListening();
      }
    };
    rec.onerror = (event) => {
      recognition = null;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        voiceActive = false; setVoiceState('off'); showNotice('Permita o acesso ao microfone para conversar por voz.');
      } else if (event.error !== 'aborted' && voiceActive) restartListening();
    };
    rec.onend = () => { if (recognition === rec) recognition = null; restartListening(); };
    try { rec.start(); } catch { recognition = null; restartListening(); }
  }
  // ---------- Voz: síntese gratuita do próprio aparelho, escolhendo a melhor voz feminina pt-BR ----------
  const VOICE_KEY = 'siart.voice.v1';
  let preferredVoice = '';
  try { preferredVoice = localStorage.getItem(VOICE_KEY) || ''; } catch { /* sem armazenamento */ }
  const synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
  let speakToken = 0;
  let speakingButton = null;

  function cleanSpeechText(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, ' O código está na tela. ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1').replace(/https?:\/\/\S+/g, ' link ')
      .replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+[.)]\s+/gm, '')
      .replace(/[#*_>|~]/g, ' ').replace(/\s*[—–]\s*/g, ', ')
      .replace(/\s+/g, ' ').trim();
  }
  // Frases curtas evitam o corte que o Chrome faz em falas longas (~15 s) e deixam a pausa natural.
  function splitSpeech(text) {
    const sentences = text.match(/[^.!?…]+[.!?…]*\s*/g) || [text];
    const out = [];
    for (const raw of sentences) {
      let part = raw.trim();
      while (part.length > 200) {
        let cut = part.lastIndexOf(',', 200); if (cut < 80) cut = part.lastIndexOf(' ', 200); if (cut < 40) cut = 200;
        out.push(part.slice(0, cut + 1).trim()); part = part.slice(cut + 1).trim();
      }
      if (part) out.push(part);
    }
    return out;
  }
  const MALE_VOICE = /\b(felipe|ant[ôo]nio|donato|daniel|ricardo|jorge|jo[ãa]o|male|masculin[oa]?)\b/i;
  function voiceScore(v) {
    const name = v.name || '', lang = String(v.lang || '').replace('_', '-');
    if (!/^pt/i.test(lang) || MALE_VOICE.test(name)) return -1;
    let score = /^pt-BR/i.test(lang) ? 40 : 10;
    if (/natural|neural/i.test(name)) score += 100;            // Edge/Windows: vozes neurais gratuitas
    if (/online/i.test(name)) score += 15;
    if (/francisca|thalita|brenda|leticia|manuela|giovanna|yara|elza|vit[óo]ria/i.test(name)) score += 60;
    if (/google/i.test(name)) score += 55;                     // Chrome: "Google português do Brasil"
    if (/luciana|fernanda|camila|helena|maria|joana|female|feminin/i.test(name)) score += 40;
    return score;
  }
  function loadVoices() {
    return new Promise((resolve) => {
      if (!synth) return resolve([]);
      const now = synth.getVoices();
      if (now.length) return resolve(now);
      const done = () => { synth.removeEventListener('voiceschanged', done); resolve(synth.getVoices()); };
      synth.addEventListener('voiceschanged', done);
      setTimeout(done, 1500);
    });
  }
  function portugueseVoices(all) { return all.filter((v) => voiceScore(v) >= 0).sort((x, y) => voiceScore(y) - voiceScore(x)); }
  function pickVoice(all) {
    const list = portugueseVoices(all);
    return list.find((v) => v.voiceURI === preferredVoice) || list[0] || null;
  }
  function stopSpeaking() {
    speakToken++;
    if (synth) synth.cancel();
    voiceSpeaking = false;
    if (speakingButton) { speakingButton.querySelector('span').textContent = 'Ouvir'; speakingButton.dataset.active = 'false'; speakingButton = null; }
  }
  async function speakVoice(text, { button = null } = {}) {
    if (!synth) { restartListening(); return; }
    stopListening();
    stopSpeaking();
    const token = ++speakToken;
    const chunks = splitSpeech(cleanSpeechText(text));
    if (!chunks.length) { if (voiceActive) restartListening(); return; }
    const voice = pickVoice(await loadVoices());
    if (token !== speakToken) return;
    voiceSpeaking = true; setVoiceState('speaking');
    if (button) { speakingButton = button; button.querySelector('span').textContent = 'Parar'; button.dataset.active = 'true'; }
    const finish = () => {
      if (token !== speakToken) return;
      voiceSpeaking = false;
      if (button && speakingButton === button) { button.querySelector('span').textContent = 'Ouvir'; button.dataset.active = 'false'; speakingButton = null; }
      if (voiceActive) restartListening(); else setVoiceState('off');
    };
    let i = 0;
    const next = () => {
      if (token !== speakToken) return;
      if (i >= chunks.length) { finish(); return; }
      const u = new SpeechSynthesisUtterance(chunks[i++]);
      u.lang = (voice && voice.lang) || 'pt-BR';
      if (voice) u.voice = voice;
      u.rate = 1; u.pitch = 1.04; u.volume = 1;
      u.onend = next;
      u.onerror = (e) => { if (e.error === 'interrupted' || e.error === 'canceled') return; next(); };
      synth.speak(u);
    };
    next();
  }
  function turnVoiceOff() {
    voiceActive = false; stopListening(); stopSpeaking(); setVoiceState('off');
  }
  if (el.voice) el.voice.addEventListener('click', () => {
    if (voiceSpeaking && voiceActive) { stopSpeaking(); restartListening(); return; }   // interrompe a fala e volta a ouvir
    if (voiceActive) { turnVoiceOff(); return; }
    if (!speechRecognitionConstructor()) { setVoiceState('unsupported'); showNotice('Este navegador não oferece reconhecimento de voz. Use o Chrome ou o Edge atualizados.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { showNotice('O microfone só funciona em páginas HTTPS. Confira o endereço do site.'); return; }
    // O clique dispara o pedido real de permissão; SpeechRecognition sozinho pode falhar sem abrir a caixa.
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      stream.getTracks().forEach((track) => track.stop());
      voiceActive = true;
      loadVoices();
      startListening();
    }).catch((error) => {
      const denied = error && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError');
      showNotice(denied ? 'O navegador bloqueou o microfone para este site. Libere nas permissões do site.' : 'Não foi possível acessar o microfone (' + ((error && error.name) || 'erro desconhecido') + ').');
    });
  });

  // Seletor discreto de modelo: abre apenas quando solicitado.
  if (ui.modelToggle && ui.modelPanel) {
    ui.modelToggle.addEventListener('click', () => {
      const open = ui.modelPanel.hidden;
      ui.modelPanel.hidden = !open;
      ui.modelToggle.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (event) => {
      if (!ui.modelPanel.hidden && !ui.modelPanel.contains(event.target) && !ui.modelToggle.contains(event.target)) {
        ui.modelPanel.hidden = true;
        ui.modelToggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // ---------- Interações ----------
  function autosize() {
    el.input.style.height = 'auto';
    el.input.style.height = Math.min(el.input.scrollHeight, 200) + 'px';
  }
  el.input.addEventListener('input', autosize);
  if (el.chatSearch) el.chatSearch.addEventListener('input', renderList);
  const openPreferences = $('open-preferences');
  const closePreferences = () => { preferences.root.hidden = true; };
  async function fillVoiceOptions() {
    if (!preferences.voice) return;
    const list = portugueseVoices(await loadVoices());
    preferences.voice.textContent = '';
    const auto = document.createElement('option'); auto.value = ''; auto.textContent = list.length ? 'Automática (melhor voz feminina disponível)' : 'Nenhuma voz em português encontrada'; preferences.voice.append(auto);
    list.forEach((v) => { const o = document.createElement('option'); o.value = v.voiceURI; o.textContent = v.name.replace(/^Microsoft\s+/, '') + ' · ' + v.lang; preferences.voice.append(o); });
    preferences.voice.value = list.some((v) => v.voiceURI === preferredVoice) ? preferredVoice : '';
    const natural = list.some((v) => /natural|neural|google/i.test(v.name));
    preferences.voiceHint.textContent = natural ? 'Vozes gratuitas do próprio aparelho. Quem fala é a voz escolhida acima.' : 'Para uma voz mais natural e gratuita, abra a Siart no Microsoft Edge (vozes "Natural", como Francisca e Thalita) ou no Google Chrome.';
  }
  openPreferences?.addEventListener('click', () => { preferences.input.value = customInstructions; preferences.root.hidden = false; fillVoiceOptions(); preferences.input.focus(); });
  preferences.voiceTest?.addEventListener('click', () => { preferredVoiceTest(); });
  function preferredVoiceTest() {
    const keep = preferredVoice; preferredVoice = preferences.voice.value;
    speakVoice('Olá! Eu sou a Siart. É assim que eu falo com você.').finally(() => { preferredVoice = keep; });
  }
  $('preferences-close')?.addEventListener('click', closePreferences);
  $('preferences-cancel')?.addEventListener('click', closePreferences);
  preferences.root?.addEventListener('click', (event) => { if (event.target === preferences.root) closePreferences(); });
  preferences.form?.addEventListener('submit', (event) => { event.preventDefault(); customInstructions = preferences.input.value.trim().slice(0,3000); try { localStorage.setItem(INSTRUCTIONS_KEY, customInstructions); } catch { /* storage unavailable */ } preferredVoice = preferences.voice ? preferences.voice.value : preferredVoice; try { localStorage.setItem(VOICE_KEY, preferredVoice); } catch { /* ok */ } stopSpeaking(); preferences.status.textContent = 'Preferências salvas neste navegador.'; setTimeout(closePreferences, 650); });
  el.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); el.form.requestSubmit(); }
  });
  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (streaming) { controller && controller.abort(); return; }
    const text = el.input.value.trim();
    if (!text && pendingAttachments.length === 0) return;
    const cur = active();
    if (cur && usable(cur) >= limits.maxMessages) { updateLimits(); ui.limitNote.classList.remove('shake'); void ui.limitNote.offsetWidth; ui.limitNote.classList.add('shake'); return; }
    if (!cur && state.chats.length >= limits.maxConversations && !makeRoom()) return;
    el.input.value = '';
    autosize();
    const files = pendingAttachments;
    pendingAttachments = [];
    renderPendingAttachments();
    sendMessage(text, files);
  });
  el.newChat.addEventListener('click', () => {
    state.activeId = null;
    save(); renderAll(); closeSidebar(); el.input.focus();
  });
  ui.limitNew.addEventListener('click', () => el.newChat.click());
  el.messages.addEventListener('click', async (e) => {
    const answerBtn = e.target.closest('.copy-answer');
    if (answerBtn) { const msg = answerBtn.closest('.msg'); const text = msg?.querySelector('.bubble')?.innerText || ''; try { await navigator.clipboard.writeText(text); answerBtn.textContent = 'Copiado'; } catch { answerBtn.textContent = 'Falha ao copiar'; } setTimeout(() => { answerBtn.textContent = 'Copiar resposta'; }, 1500); return; }
    const retryBtn = e.target.closest('.retry-btn');
    if (retryBtn) {
      const chat = active();
      const last = chat && chat.messages[chat.messages.length - 1];
      if (streaming || !last || (!last.error && !last.uiErrors)) return;
      chat.messages.pop();
      const asked = chat.messages.pop();
      if (!asked) return;
      save();
      sendMessage(asked.content, asked.attachments || []);
      return;
    }
    const listenBtn = e.target.closest('.listen-answer');
    if (listenBtn) {
      if (speakingButton === listenBtn) { stopSpeaking(); if (voiceActive) restartListening(); else setVoiceState('off'); return; }
      const text = listenBtn.closest('.msg')?.querySelector('.bubble')?.innerText || '';
      speakVoice(text, { button: listenBtn });
      return;
    }
    const btn = e.target.closest('.copy');
    if (!btn) return;
    const code = btn.closest('.code').querySelector('code').textContent;
    try { await navigator.clipboard.writeText(code); btn.textContent = 'Copiado'; }
    catch { btn.textContent = 'Não foi possível copiar'; }
    setTimeout(() => { btn.textContent = 'Copiar'; }, 1500);
  });

  function openSidebar() { el.sidebar.classList.add('open'); el.scrim.classList.add('show'); }
  function closeSidebar() { el.sidebar.classList.remove('open'); el.scrim.classList.remove('show'); }
  el.menu.addEventListener('click', openSidebar);
  el.scrim.addEventListener('click', closeSidebar);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSidebar(); if (streaming && controller && preferences.root.hidden) controller.abort(); } });
  const jump = $('jump');
  const updateJump = () => { if (jump) jump.hidden = el.messages.scrollHeight - el.messages.scrollTop - el.messages.clientHeight < 160; };
  el.messages.addEventListener('scroll', updateJump, { passive: true });
  if (jump) jump.addEventListener('click', () => el.messages.scrollTo({ top: el.messages.scrollHeight, behavior: 'smooth' }));
  new MutationObserver(updateJump).observe(el.messages, { childList: true, subtree: true });

  // ---------- Acesso restrito (opcional) ----------
  const login = { box: document.getElementById('login'), form: document.getElementById('login-form'), code: document.getElementById('code'), err: document.getElementById('login-err') };
  function showLogin() { if (window.SiartAuth && window.SiartAuth.active) { window.SiartAuth.showLogin(); return; } login.box.hidden = false; login.code.focus(); }
  window.addEventListener('siart:auth', showLogin);
  login.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    login.err.hidden = true;
    try {
      const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: login.code.value }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Não foi possível entrar.');
      login.code.value = '';
      login.box.hidden = true;
      checkStatus();
      if (window.SiartProject && window.SiartProject.isOpen()) window.SiartProject.refresh();
    } catch (err) { login.err.textContent = err.message; login.err.hidden = false; }
  });

  // ---------- Inicialização ----------
  function checkStatus() {
    fetch('/api/status').then((r) => r.json()).then((s) => {
      window.dispatchEvent(new CustomEvent('siart:status', { detail: s }));
      if (s.locked) { if (!s.accounts) showLogin(); return; }
      tiers = s.tiers || [];
      if (s.limits) limits = s.limits;
      renderTiers(s.defaultTier);
      updateLimits();
      el.banner.hidden = !!s.ready;
      if (!s.ready) el.banner.textContent = 'Nenhuma chave de IA configurada no servidor (GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY ou SAMBANOVA_API_KEY). O chat não vai responder até haver ao menos uma.';
    }).catch(() => {
      el.banner.textContent = 'Não foi possível contatar o servidor da Siart.'; el.banner.hidden = false;
    });
  }
  checkStatus();
  setStreaming(false);
  renderAll();
})();
