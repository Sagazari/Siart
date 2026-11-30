'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createServer, loadConfig } = require('../src/server');
const { createAccounts } = require('../src/accounts');
const plans = require('../src/plans');
const { runGithubTool, GH_TOOLS } = require('../src/github');

const log = console.log; // o servidor registra cada requisição; silencia durante os testes
async function start(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siart-acc-'));
  const env = { DATA_DIR: dir, ALLOW_DEV_LOGIN: '1', KIWIFY_WEBHOOK_TOKEN: 'segredo', KIWIFY_PRODUCT_MAP: JSON.stringify({ p1: 'pro:monthly', p3: 'ultra:yearly' }), ...extra };
  console.log = () => {};
  const server = createServer(loadConfig(env));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((r) => { console.log = log; server.close(r); });
  return { base, dir, close };
}
const post = (base, p, body, cookie) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
async function login(base, email = 'cliente@exemplo.com') {
  const r = await post(base, '/api/dev-login', { email });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}
const status = async (base, cookie) => (await fetch(base + '/api/status', { headers: { Cookie: cookie } })).json();
const webhook = (base, body, token = 'segredo') => {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac('sha1', token).update(raw).digest('hex');
  return fetch(`${base}/api/webhook-placeholder`.replace('/api/webhook-placeholder', `/api/kiwify/webhook?signature=${sig}`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
};

test('planos: cada modelo exige o plano certo e o plano vencido volta para Free', () => {
  assert.equal(plans.requiredPlan('basse'), 'free');
  assert.equal(plans.requiredPlan('absoluty'), 'pro');
  assert.equal(plans.requiredPlan('elysium'), 'super');
  assert.equal(plans.requiredPlan('siartcode'), 'ultra');
  assert.equal(plans.canUseTier('super', 'absoluty'), true);
  assert.equal(plans.canUseTier('pro', 'elysium'), false);
  assert.equal(plans.effectivePlan({ plan: 'ultra', planUntil: Date.now() - 1 }), 'free');
  assert.equal(plans.PRICES.pro.monthly, 14.99); assert.equal(plans.PRICES.ultra.yearly, 730.99);
});

test('sessão assinada: adulterada ou vencida é recusada', () => {
  const a = createAccounts({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'siart-s-')), env: {} });
  const s = a.signSession('Fulano@Exemplo.com');
  assert.equal(a.verifySession(s), 'fulano@exemplo.com');
  assert.equal(a.verifySession(s.slice(0, -2) + 'xx'), null);
  assert.equal(a.verifySession(s, Date.now() + 31 * 86_400_000), null);
});

test('com contas ligadas, sem login nada abre; login de desenvolvimento libera', async () => {
  const s = await start();
  try {
    const st = await (await fetch(s.base + '/api/status')).json();
    assert.equal(st.locked, true); assert.equal(st.accounts, true); assert.equal(st.login.dev, true);
    assert.equal((await post(s.base, '/api/chat', { messages: [{ role: 'user', content: 'oi' }] })).status, 401);
    const cookie = await login(s.base);
    const me = await status(s.base, cookie);
    assert.equal(me.account.plan, 'free'); assert.equal(me.needsPlanPick, true);
    const lock = Object.fromEntries(me.tiers.map((t) => [t.id, t.locked]));
    assert.deepEqual(lock, { absoluty: true, elysium: true, siartcode: true, moyenne: false, basse: false });
  } finally { await s.close(); }
});

test('Free não usa Absoluty; Kiwify libera o Pro; reembolso volta ao Free', async () => {
  const s = await start();
  try {
    const cookie = await login(s.base, 'maria@exemplo.com');
    const msg = { messages: [{ role: 'user', content: 'oi' }] };
    const blocked = await post(s.base, '/api/chat', { ...msg, tier: 'absoluty' }, cookie);
    assert.equal(blocked.status, 403); assert.equal((await blocked.json()).plan, 'pro');
    assert.equal((await webhook(s.base, { webhook_event_type: 'order_approved', Customer: { email: 'maria@exemplo.com' }, Product: { product_id: 'p1' } }, 'errado')).status, 401);
    assert.equal((await webhook(s.base, { webhook_event_type: 'order_approved', Customer: { email: 'maria@exemplo.com' }, Product: { product_id: 'p1' } })).status, 200);
    const pro = await status(s.base, cookie);
    assert.equal(pro.account.plan, 'pro'); assert.equal(pro.account.period, 'monthly'); assert.equal(pro.needsPlanPick, false);
    assert.notEqual((await post(s.base, '/api/chat', { ...msg, tier: 'absoluty' }, cookie)).status, 403); // sem chave de IA: 503, mas a permissão passou
    assert.equal((await post(s.base, '/api/chat', { ...msg, tier: 'elysium' }, cookie)).status, 403);
    await webhook(s.base, { webhook_event_type: 'order_refunded', Customer: { email: 'maria@exemplo.com' }, Product: { product_id: 'p1' } });
    assert.equal((await status(s.base, cookie)).account.plan, 'free');
  } finally { await s.close(); }
});

test('escolher plano: Free confirma; plano pago devolve o link da Kiwify com o e-mail', async () => {
  const s = await start({ KIWIFY_LINK_PRO_MONTHLY: 'https://pay.kiwify.com.br/abc123' });
  try {
    const cookie = await login(s.base);
    const r = await post(s.base, '/api/plan/choose', { plan: 'pro', period: 'monthly' }, cookie);
    assert.equal(r.status, 200);
    const u = new URL((await r.json()).url); assert.equal(u.hostname, 'pay.kiwify.com.br'); assert.equal(u.searchParams.get('email'), 'cliente@exemplo.com');
    assert.equal((await post(s.base, '/api/plan/choose', { plan: 'super', period: 'yearly' }, cookie)).status, 503); // link não configurado
    assert.equal((await post(s.base, '/api/plan/choose', { plan: 'ouro', period: 'monthly' }, cookie)).status, 400);
    assert.equal((await post(s.base, '/api/plan/choose', { plan: 'free' }, cookie)).status, 200);
    assert.equal((await status(s.base, cookie)).needsPlanPick, false);
  } finally { await s.close(); }
});

test('GitHub e Siart Code só no Ultra; token guardado criptografado', async () => {
  const s = await start();
  try {
    const cookie = await login(s.base);
    assert.equal((await post(s.base, '/api/github', { token: 'ghp_' + 'a'.repeat(30) }, cookie)).status, 403);
    await webhook(s.base, { webhook_event_type: 'order_approved', Customer: { email: 'cliente@exemplo.com' }, Product: { product_id: 'p3' } });
    const ultra = await status(s.base, cookie);
    assert.equal(ultra.account.plan, 'ultra'); assert.equal(ultra.tiers.find((t) => t.id === 'siartcode').locked, false);
    assert.equal((await post(s.base, '/api/github', { token: 'curto' }, cookie)).status, 400);
    const a = createAccounts({ dataDir: s.dir, env: {} });
    a.setGithub('cliente@exemplo.com', 'ghp_segredo_de_teste_123456', 'cliente');
    const raw = fs.readFileSync(fs.readdirSync(path.join(s.dir, 'users')).map((f) => path.join(s.dir, 'users', f))[0], 'utf8');
    assert.ok(!raw.includes('ghp_segredo_de_teste_123456'));
    assert.equal(a.getGithubToken('cliente@exemplo.com'), 'ghp_segredo_de_teste_123456');
  } finally { await s.close(); }
});

test('suporte grava o pedido; produção sem Google nunca fica aberta', async () => {
  const s = await start();
  try {
    const cookie = await login(s.base);
    assert.equal((await post(s.base, '/api/support', { subject: 'oi', message: 'curta' }, cookie)).status, 400);
    assert.equal((await post(s.base, '/api/support', { subject: 'Dúvida de cobrança', message: 'Minha assinatura não apareceu.' }, cookie)).status, 200);
    assert.equal(fs.readdirSync(path.join(s.dir, 'support')).length, 1);
  } finally { await s.close(); }
  const p = await start({ NODE_ENV: 'production', ALLOW_DEV_LOGIN: '0' });
  try {
    const st = await (await fetch(p.base + '/api/status')).json();
    assert.equal(st.locked, true); assert.equal(st.login.google, false);
    assert.equal((await post(p.base, '/api/dev-login', { email: 'x@y.com' })).status, 404);
    assert.equal((await post(p.base, '/api/chat', { messages: [{ role: 'user', content: 'oi' }] })).status, 401);
  } finally { await p.close(); }
});

test('Siart Code: ferramentas do GitHub recusam caminhos perigosos, branch principal e falta de token', async () => {
  assert.deepEqual(GH_TOOLS.map((t) => t.function.name), ['gh_list_repos', 'gh_get_tree', 'gh_read_file', 'gh_commit_files', 'gh_open_pr']);
  assert.equal((await runGithubTool('', 'gh_list_repos', {})).ok, false);
  assert.match((await runGithubTool('t', 'gh_read_file', { repo: 'a/b', path: '../etc/passwd' })).error, /Caminho inválido/);
  assert.match((await runGithubTool('t', 'gh_read_file', { repo: 'nao-valido', path: 'x' })).error, /Repositório inválido/);
  assert.match((await runGithubTool('t', 'gh_open_pr', { repo: 'a/b', head: 'main', title: 'x' })).error, /siart\//);
});

// ---------- o que chega ao modelo em cada plano ----------
const http = require('node:http');
async function fakeProvider() {
  const hits = [];
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => {
      hits.push(b ? JSON.parse(b) : {});
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`); res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { hits, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const upgrade = (base, email, product) => webhook(base, { webhook_event_type: 'order_approved', Customer: { email }, Product: { product_id: product } });

test('Elysium recebe a doutrina e mais tokens no Ultra; Siart Code recebe as ferramentas do GitHub', async () => {
  const up = await fakeProvider();
  const s = await start({ GROQ_API_KEY: 'k', GROQ_BASE_URL: up.url, TIER_ELYSIUM: 'groq:modelo-x', TIER_SIARTCODE: 'groq:modelo-x', TIER_ABSOLUTY: 'groq:modelo-x', KIWIFY_PRODUCT_MAP: JSON.stringify({ p2: 'super:monthly', p3: 'ultra:yearly' }) });
  try {
    const msg = { messages: [{ role: 'user', content: 'oi' }] };
    const c1 = await login(s.base, 'super@exemplo.com'); await upgrade(s.base, 'super@exemplo.com', 'p2');
    await (await post(s.base, '/api/chat', { ...msg, tier: 'elysium' }, c1)).text();
    const h1 = up.hits.at(-1);
    assert.match(h1.messages[0].content, /ELYSIUM/); assert.match(h1.messages[0].content, /apple\.com/); assert.match(h1.messages[0].content, /gemini\.google\.com/);
    assert.equal(h1.max_completion_tokens, 32768);
    assert.equal((await post(s.base, '/api/chat', { ...msg, tier: 'siartcode' }, c1)).status, 403); // Super não tem Siart Code

    const c2 = await login(s.base, 'ultra@exemplo.com'); await upgrade(s.base, 'ultra@exemplo.com', 'p3');
    await (await post(s.base, '/api/chat', { ...msg, tier: 'elysium' }, c2)).text();
    assert.equal(up.hits.at(-1).max_completion_tokens, 65536); // Ultra: o dobro de tokens por resposta
    await (await post(s.base, '/api/chat', { ...msg, tier: 'siartcode' }, c2)).text();
    const h3 = up.hits.at(-1);
    assert.match(h3.messages[0].content, /SIART CODE/);
    assert.ok(h3.tools.some((t) => t.function.name === 'gh_commit_files') && h3.tools.some((t) => t.function.name === 'write_project_file'));
    await (await post(s.base, '/api/chat', { ...msg, tier: 'absoluty' }, c2)).text();
    assert.ok(!up.hits.at(-1).tools.some((t) => t.function.name.startsWith('gh_'))); // só o Siart Code tem GitHub
  } finally { await s.close(); await up.close(); }
});
