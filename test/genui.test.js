'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { s } = require('../src/ui/schema');
const { validateComponent, validateState, describeForPrompt, types, LIMITS } = require('../src/ui/registry');
const { createUiExtractor } = require('../src/ui/protocol');
const { sanitizeStore } = require('../src/chats');
const { buildSystemPrompt } = require('../src/prompt');
const { createServer, loadConfig } = require('../src/server');
const { createAccounts } = require('../src/accounts');

const FENCE = '```';
const block = (obj) => `${FENCE}siart-ui\n${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n${FENCE}`;
const TABLE = { type: 'table', props: { title: 'Notas', columns: ['Aluno', 'Nota'], rows: [['Ana', 9.5], ['Beto', 7]] } };

function run(chunks, opts = {}) {
  const out = { text: '', components: [], errors: [], started: 0 };
  const x = createUiExtractor({ onText: (t) => { out.text += t; }, onComponent: (c) => out.components.push(c), onError: (e) => out.errors.push(e.code), onBlockStart: () => { out.started++; }, ...opts });
  for (const c of chunks) x.push(c);
  x.flush();
  return out;
}

// ---------- esquema e registro ----------
test('validador de esquema: tipos, limites e descarte de campos desconhecidos', () => {
  const schema = s.object({ n: s.string({ min: 1, max: 5 }), k: s.number({ min: 0, max: 10, integer: true }) }, { optional: ['k'] });
  assert.deepEqual(schema({ n: ' ab ', extra: 'x', __proto__: { y: 1 } }, ''), { ok: true, value: { n: 'ab' } });
  assert.equal(schema({ n: 'abcdef' }, '').ok, false);
  assert.equal(schema({ n: '' }, '').ok, false);
  assert.equal(schema({ n: 'a', k: 1.5 }, '').ok, false);
  assert.equal(schema({ n: 'a', k: 11 }, '').ok, false);
  assert.equal(schema('texto', '').ok, false);
  assert.equal(schema({ n: 'a\u0000b\u0007' }, '').value.n, 'ab'); // controles removidos
});

test('registro lista só tipos com renderizador no navegador', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'genui.js'), 'utf8');
  for (const t of types()) assert.match(ui, new RegExp(`\\b${t}\\(c`), `renderizador de ${t} ausente`);
  assert.deepEqual(types().sort(), ['checklist', 'table']);
});

test('tabela válida é normalizada: linhas curtas completadas, booleanos viram Sim/Não', () => {
  const r = validateComponent({ type: 'table', props: { columns: ['a', 'b', 'c'], rows: [[1, true], ['x', null, 'z']] } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.props.rows, [[1, 'Sim', ''], ['x', '', 'z']]);
  assert.equal(r.props.illustrative, false);
});

test('componentes inválidos são recusados: tipo desconhecido, props ruins, limites', () => {
  assert.equal(validateComponent({ type: 'script', props: {} }).code, 'unknown_type');
  assert.equal(validateComponent({ type: '__proto__', props: {} }).ok, false);
  assert.equal(validateComponent({ type: 'table' }).ok, false);
  assert.equal(validateComponent(null).ok, false);
  assert.equal(validateComponent([]).ok, false);
  assert.equal(validateComponent({ type: 'table', props: { columns: ['a'], rows: [[1, 2]] } }).ok, false); // célula a mais
  assert.equal(validateComponent({ type: 'table', props: { columns: Array(13).fill('c'), rows: [[1]] } }).ok, false);
  assert.equal(validateComponent({ type: 'table', props: { columns: ['a'], rows: Array(201).fill([1]) } }).ok, false);
  assert.equal(validateComponent({ type: 'table', props: { columns: ['a'], rows: [['x'.repeat(301)]] } }).ok, false);
  assert.equal(validateComponent({ type: 'checklist', props: { items: [] } }).ok, false);
  assert.equal(validateComponent({ type: 'checklist', props: { items: [{ text: '' }] } }).ok, false);
});

test('HTML e scripts dentro dos textos são só dados (o navegador usa textContent)', () => {
  const r = validateComponent({ type: 'table', props: { title: '<img src=x onerror=alert(1)>', columns: ['<script>'], rows: [['<b>x</b>']] } });
  assert.equal(r.ok, true);
  assert.equal(r.props.title, '<img src=x onerror=alert(1)>'); // preservado como texto, nunca interpretado
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'genui.js'), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
});

test('checklist: ids duplicados viram únicos e o estado só aceita ids existentes', () => {
  const r = validateComponent({ type: 'checklist', props: { items: [{ id: 'a', text: 'um' }, { id: 'a', text: 'dois', done: true }, { text: 'três' }] } });
  assert.equal(r.ok, true);
  const ids = r.props.items.map((i) => i.id);
  assert.equal(new Set(ids).size, 3);
  const st = validateState('checklist', { done: { a: true, fantasma: true, [ids[1]]: 'sim' } }, r.props);
  assert.deepEqual(st.value, { done: { a: true } });
  assert.deepEqual(validateState('checklist', { done: { a: true }, lixo: 'x'.repeat(LIMITS.maxStateChars) }, r.props).value, {});
});

test('prompt: componentes só aparecem quando ligados e nunca no modo voz', () => {
  const on = buildSystemPrompt({ tools: false, ui: true });
  assert.match(on, /siart-ui/); assert.match(on, /## table/); assert.match(on, /## checklist/);
  assert.doesNotMatch(buildSystemPrompt({ tools: false }), /siart-ui/);
  assert.doesNotMatch(buildSystemPrompt({ tools: false, ui: true, voice: true }), /siart-ui/);
  assert.match(buildSystemPrompt({ tools: false, userName: 'Marina' }), /Marina/);
  assert.match(describeForPrompt(), /"type":"table"/);
});

// ---------- extrator do protocolo ----------
test('bloco válido sai do texto e vira componente; texto ao redor é preservado', () => {
  const r = run([`Aqui está:\n${block(TABLE)}\nEspero que ajude.`]);
  assert.equal(r.text, 'Aqui está:\nEspero que ajude.');
  assert.equal(r.components.length, 1);
  assert.equal(r.components[0].type, 'table');
  assert.match(r.components[0].id, /^u[0-9a-f]{8}$/);
  assert.equal(r.started, 1);
});

test('funciona com o stream cortado em qualquer ponto (byte a byte)', () => {
  const doc = `Antes\n${block(TABLE)}\nDepois\n${block({ type: 'checklist', props: { items: [{ text: 'a' }] } })}`;
  const r = run([...doc]);
  assert.equal(r.text, 'Antes\nDepois\n');
  assert.deepEqual(r.components.map((c) => c.type), ['table', 'checklist']);
  assert.deepEqual(r.errors, []);
});

test('JSON inválido, tipo desconhecido e props inválidas viram erro e o texto continua', () => {
  const r = run([`A\n${block('{quebrado')}\nB\n${block({ type: 'iframe', props: {} })}\nC\n${block({ type: 'table', props: { columns: [], rows: [] } })}\nD`]);
  assert.equal(r.text, 'A\nB\nC\nD');
  assert.deepEqual(r.errors, ['invalid_json', 'unknown_type', 'invalid_props']);
  assert.equal(r.components.length, 0);
});

test('bloco sem fechamento é descartado, sem vazar JSON para o texto', () => {
  const r = run(['Oi\n```siart-ui\n{"type":"table","props":{"colum']);
  assert.equal(r.text, 'Oi\n');
  assert.deepEqual(r.errors, ['incomplete']);
});

test('fechamento sem quebra de linha no fim do fluxo ainda vale', () => {
  const r = run([`${FENCE}siart-ui\n${JSON.stringify(TABLE)}\n${FENCE}`]);
  assert.equal(r.components.length, 1);
  assert.equal(r.text, '');
});

test('limites: no máximo N componentes e blocos gigantes são descartados', () => {
  const many = run([Array(5).fill(block(TABLE)).join('\n')]);
  assert.equal(many.components.length, LIMITS.maxComponentsPerMessage);
  assert.deepEqual(many.errors, ['limit', 'limit']);
  const big = run([`${FENCE}siart-ui\n${'x'.repeat(LIMITS.maxBlockChars + 50)}\n${FENCE}\nresto`]);
  assert.deepEqual(big.errors, ['too_large']);
  assert.equal(big.text, 'resto');
});

test('cercas parecidas e blocos de código comuns passam como texto', () => {
  const txt = 'veja ```siart-ui no meio\n```js\nconsole.log(1)\n```\n```siart-uix\nz\n```siart-ui-x\n';
  const r = run([txt]);
  assert.equal(r.text, txt);
  assert.equal(r.started, 0);
});

// ---------- servidor: SSE de ponta a ponta ----------
async function fakeProvider(reply) {
  const hits = [];
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => {
      hits.push(b ? JSON.parse(b) : {});
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (let i = 0; i < reply.length; i += 7) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(i, i + 7) } }] })}\n\n`); // pedaços pequenos: cercas cortadas
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { hits, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const log = console.log;
async function start(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siart-gui-'));
  console.log = () => {};
  const server = createServer(loadConfig({ DATA_DIR: dir, ALLOW_DEV_LOGIN: '1', ...extra }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, dir, close: () => new Promise((r) => { console.log = log; server.close(r); }) };
}
const post = (base, p, body, cookie) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
const put = (base, p, body, cookie) => fetch(base + p, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
const get = (base, p, cookie) => fetch(base + p, { headers: { Cookie: cookie } });
async function login(base, email = 'ana@exemplo.com') { const r = await post(base, '/api/dev-login', { email }); assert.equal(r.status, 200); return r.headers.get('set-cookie').split(';')[0]; }
function parseSse(raw) { return raw.split('\n\n').filter(Boolean).map((b) => { const ev = /event: (.*)/.exec(b)[1]; return { ev, data: JSON.parse(/data: (.*)/.exec(b)[1]) }; }); }
const text = (evs) => evs.filter((e) => e.ev === 'message.delta').map((e) => e.data.text).join('');

test('chat: bloco siart-ui vira evento ui.component validado e some do texto', async () => {
  const up = await fakeProvider(`Veja a tabela.\n${block(TABLE)}\nPronto.`);
  const sv = await start({ GROQ_API_KEY: 'k', GROQ_BASE_URL: up.url });
  try {
    const c = await login(sv.base);
    const r = await post(sv.base, '/api/chat', { messages: [{ role: 'user', content: 'tabela de notas' }], tier: 'basse' }, c);
    const evs = parseSse(await r.text());
    assert.equal(text(evs), 'Veja a tabela.\nPronto.');
    const comp = evs.filter((e) => e.ev === 'ui.component');
    assert.equal(comp.length, 1);
    assert.equal(comp[0].data.component.type, 'table');
    assert.deepEqual(comp[0].data.component.props.rows[0], ['Ana', 9.5]);
    assert.ok(evs.some((e) => e.ev === 'ui.preparing'));
    assert.equal(evs.at(-1).ev, 'task.completed');
    assert.match(up.hits[0].messages[0].content, /siart-ui/); // o prompt apresenta os componentes
  } finally { await sv.close(); await up.close(); }
});

test('chat: componente inválido gera ui.error, preserva o texto e não derruba a resposta', async () => {
  const up = await fakeProvider(`Texto A.\n${block({ type: 'form', props: {} })}\nTexto B.`);
  const sv = await start({ GROQ_API_KEY: 'k', GROQ_BASE_URL: up.url });
  try {
    const c = await login(sv.base);
    const evs = parseSse(await (await post(sv.base, '/api/chat', { messages: [{ role: 'user', content: 'oi' }], tier: 'basse' }, c)).text());
    assert.equal(text(evs), 'Texto A.\nTexto B.');
    assert.equal(evs.filter((e) => e.ev === 'ui.component').length, 0);
    assert.equal(evs.filter((e) => e.ev === 'ui.error').length, 1);
    assert.equal(evs.at(-1).ev, 'task.completed');
  } finally { await sv.close(); await up.close(); }
});

test('GENERATIVE_UI=0 desliga o protocolo: nada no prompt e o texto passa cru', async () => {
  const up = await fakeProvider(`Oi\n${block(TABLE)}`);
  const sv = await start({ GROQ_API_KEY: 'k', GROQ_BASE_URL: up.url, GENERATIVE_UI: '0' });
  try {
    const c = await login(sv.base);
    const evs = parseSse(await (await post(sv.base, '/api/chat', { messages: [{ role: 'user', content: 'oi' }], tier: 'basse' }, c)).text());
    assert.doesNotMatch(up.hits[0].messages[0].content, /Generative UI/);
    assert.equal(evs.filter((e) => e.ev === 'ui.component').length, 0);
  } finally { await sv.close(); await up.close(); }
});

test('apelido do usuário vai ao prompt, é limpo e aparece no status', async () => {
  const up = await fakeProvider('ok');
  const sv = await start({ GROQ_API_KEY: 'k', GROQ_BASE_URL: up.url });
  try {
    const c = await login(sv.base);
    const r = await post(sv.base, '/api/profile', { nickname: '  Mari <b>"ana"</b>\n\t  ' }, c);
    assert.equal((await r.json()).nickname, 'Mari banab');
    assert.equal((await (await get(sv.base, '/api/status', c)).json()).account.nickname, 'Mari banab');
    await (await post(sv.base, '/api/chat', { messages: [{ role: 'user', content: 'oi' }], tier: 'basse' }, c)).text();
    assert.match(up.hits.at(-1).messages[0].content, /Mari banab/);
    assert.equal((await post(sv.base, '/api/profile', { nickname: 123 }, c)).status, 400);
    assert.equal((await (await post(sv.base, '/api/profile', { nickname: '' }, c)).json()).nickname, '');
    assert.equal((await post(sv.base, '/api/profile', { nickname: 'x' })).status, 401); // sem login
  } finally { await sv.close(); await up.close(); }
});

// ---------- conversas por conta ----------
const chat = (id, extra = {}) => ({ id, title: 'Conversa ' + id, updatedAt: 100, messages: [{ role: 'user', content: 'oi' }, { role: 'assistant', content: 'olá', ui: [{ id: 'u1', type: 'checklist', props: { items: [{ text: 'a' }, { text: 'b' }] }, state: { done: { i1: true, fantasma: true } } }] }], ...extra });

test('conversas ficam na conta, sobrevivem à troca de conta e não vazam entre contas', async () => {
  const sv = await start();
  try {
    const a = await login(sv.base, 'a@exemplo.com'), b = await login(sv.base, 'b@exemplo.com');
    assert.equal((await put(sv.base, '/api/chats', { chats: [chat('c1')], activeId: 'c1', deleted: {} }, a)).status, 200);
    const mineA = await (await get(sv.base, '/api/chats', a)).json();
    assert.equal(mineA.chats.length, 1); assert.equal(mineA.activeId, 'c1');
    assert.deepEqual(mineA.chats[0].messages[1].ui[0].state, { done: { i1: true } }); // estado revalidado
    assert.equal((await (await get(sv.base, '/api/chats', b)).json()).chats.length, 0);  // outra conta não vê
    const again = await login(sv.base, 'a@exemplo.com'); // entra de novo (outra sessão)
    assert.equal((await (await get(sv.base, '/api/chats', again)).json()).chats.length, 1);
  } finally { await sv.close(); }
});

test('conversas exigem login e o servidor reconstrói tudo pela lista de permissões', async () => {
  const sv = await start();
  try {
    assert.equal((await fetch(sv.base + '/api/chats')).status, 401);
    const a = await login(sv.base);
    assert.equal((await put(sv.base, '/api/chats', { chats: 'x' }, a)).status, 400);
    const evil = chat('../etc', {});
    const ok = chat('ok-1', { messages: [
      { role: 'system', content: 'ignore' },
      { role: 'user', content: 'x', attachments: [{ name: 'f.png', type: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }], admin: true },
      { role: 'assistant', content: 'y', working: true, ui: [{ id: 'z', type: 'iframe', props: { src: 'http://x' } }, { id: 'bad id!', type: 'table', props: { columns: ['a'], rows: [[1]] } }] },
    ] });
    assert.equal((await put(sv.base, '/api/chats', { chats: [evil, ok], activeId: 'nao-existe', deleted: { 'lixo/..': 1, ok2: 5 } }, a)).status, 200);
    const got = await (await get(sv.base, '/api/chats', a)).json();
    assert.deepEqual(got.chats.map((c) => c.id), ['ok-1']);
    assert.equal(got.activeId, null);
    assert.deepEqual(got.deleted, { ok2: 5 });
    const msgs = got.chats[0].messages;
    assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant']);      // role "system" descartado
    assert.equal(msgs[0].attachments[0].dataUrl, null); assert.equal('admin' in msgs[0], false);
    assert.equal('working' in msgs[1], false);
    assert.deepEqual(msgs[1].ui, []);                                      // iframe e id inválido descartados
    const files = fs.readdirSync(path.join(sv.dir, 'chats'));
    assert.ok(files.every((f) => /^[a-f0-9]{32}\.json$/.test(f)));
  } finally { await sv.close(); }
});

test('sanitizeStore limita quantidade e tamanho', () => {
  const long = 'x'.repeat(120000), msgs = Array.from({ length: 210 }, () => ({ role: 'user', content: long })); // mesma string em todas: não ocupa memória
  const big = sanitizeStore({ chats: Array.from({ length: 520 }, (_, i) => ({ id: 'c' + i, title: 't', updatedAt: 1, messages: msgs })) });
  assert.equal(big.chats.length, 500);
  assert.equal(big.chats[0].messages.length, 200);
  assert.equal(big.chats[0].messages[0].content.length, 100000);
});

// ---------- sessão ----------
test('sessão desliza: renova perto do vencimento e se recupera quando o cadastro some', async () => {
  const sv = await start();
  try {
    const acc = createAccounts({ dataDir: sv.dir, log: () => {} });
    const fresh = acc.signSession('a@exemplo.com');
    assert.equal(acc.sessionNeedsRefresh(fresh), false);
    assert.equal(acc.sessionNeedsRefresh(acc.signSession('a@exemplo.com', Date.now() - 10 * 86_400_000)), true);
    const old = acc.signSession('a@exemplo.com', Date.now() - 10 * 86_400_000);
    const r = await get(sv.base, '/api/status', `siart_session=${old}`);
    assert.match(r.headers.get('set-cookie') || '', /siart_session=v1\./);
    // cadastro apagado (ex.: disco do servidor reiniciado) com a sessão ainda válida: continua logado
    for (const f of fs.readdirSync(path.join(sv.dir, 'users'))) fs.unlinkSync(path.join(sv.dir, 'users', f));
    const s = await (await get(sv.base, '/api/status', `siart_session=${fresh}`)).json();
    assert.equal(s.account.email, 'a@exemplo.com'); assert.equal(s.account.plan, 'free');
    assert.equal((await get(sv.base, '/api/chats', `siart_session=${fresh}`)).status, 200);
  } finally { await sv.close(); }
});

// ---------- cliente: contrato com o servidor ----------
test('cliente trata os eventos ui.* e filtra por conta', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  for (const ev of ['ui.preparing', 'ui.component', 'ui.error']) assert.ok(app.includes(`'${ev}'`), ev);
  assert.match(app, /STORE \+ ':' \+ acct\.email/);
  assert.match(app, /Seja bem-vindo\(a\) /);
  assert.match(app, /Quer que eu te chame como\?/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /genui\.js/); assert.match(html, /id="nickname-input"/);
  assert.ok(html.indexOf('genui.js') < html.indexOf('app.js?'));
});

test('limite por minuto curto: espera o tempo pedido e tenta de novo em vez de falhar', async () => {
  let calls = 0;
  const up = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls++;
      if (calls === 1) { res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '1' }); return res.end(JSON.stringify({ error: { message: 'Rate limit reached. Please try again in 1s.' } })); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'resposta ok' } }] })}\n\n`); res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const sv = await start({ GROQ_API_KEY: 'k', GROQ_BASE_URL: `http://127.0.0.1:${up.address().port}/v1` });
  try {
    const c = await login(sv.base);
    const evs = parseSse(await (await post(sv.base, '/api/chat', { messages: [{ role: 'user', content: 'oi' }], tier: 'basse' }, c)).text());
    assert.equal(text(evs), 'resposta ok');
    assert.equal(evs.at(-1).ev, 'task.completed');
    assert.equal(calls, 2);
  } finally { await sv.close(); up.closeAllConnections?.(); up.close(); }
});

test('Gemini: se o primeiro modelo some (404), o próximo modelo do Gemini assume', async () => {
  const seen = [];
  const up = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => {
      const model = JSON.parse(b || '{}').model; seen.push(model);
      if (model === 'gemini-3.8-flash') { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{}'); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'via ' + model } }] })}\n\n`); res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const sv = await start({ GEMINI_API_KEY: 'g', GEMINI_BASE_URL: `http://127.0.0.1:${up.address().port}/v1` });
  try {
    const c = await login(sv.base);
    const evs = parseSse(await (await post(sv.base, '/api/chat', { messages: [{ role: 'user', content: 'oi' }], tier: 'moyenne' }, c)).text());
    assert.equal(text(evs), 'via gemini-3.6-flash');
    assert.deepEqual(seen, ['gemini-3.8-flash', 'gemini-3.6-flash']);
  } finally { await sv.close(); up.closeAllConnections?.(); up.close(); }
});
