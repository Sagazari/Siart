'use strict';
// Contas: login com Google, sessões assinadas, plano do usuário, webhook da Kiwify, token do GitHub (criptografado) e suporte.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PLAN_ORDER, isPlan } = require('./plans');

const sha256 = (s) => crypto.createHash('sha256').update(s);
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const normEmail = (e) => String(e || '').trim().toLowerCase();
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const SESSION_DAYS = 30;

function createAccounts({ dataDir, env = process.env, log = () => {} }) {
  fs.mkdirSync(path.join(dataDir, 'users'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dataDir, 'support'), { recursive: true, mode: 0o700 });

  // Segredo de assinatura: variável de ambiente ou arquivo gerado uma vez em DATA_DIR.
  let secret = env.SESSION_SECRET || '';
  if (!secret) {
    const f = path.join(dataDir, '.session-secret');
    try { secret = fs.readFileSync(f, 'utf8').trim(); } catch { /* ainda não existe */ }
    if (!secret) { secret = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, secret, { mode: 0o600 }); }
  }
  const hmac = (label, data) => crypto.createHmac('sha256', secret).update(`${label}.${data}`).digest('base64url');
  const eq = (a, b) => { const A = sha256(String(a)).digest(), B = sha256(String(b)).digest(); return crypto.timingSafeEqual(A, B); };

  // ---------- Sessão ----------
  function signSession(email, now = Date.now()) {
    const payload = b64u(JSON.stringify({ e: normEmail(email), exp: now + SESSION_DAYS * 86_400_000 }));
    return `v1.${payload}.${hmac('sess', payload)}`;
  }
  function verifySession(value, now = Date.now()) {
    const parts = String(value || '').split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !eq(parts[2], hmac('sess', parts[1]))) return null;
    try { const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); return p.exp > now && EMAIL_RE.test(p.e) ? p.e : null; } catch { return null; }
  }
  // Sessão deslizante: quem usa o site continua conectado. Renova quando restam menos de 23 dos 30 dias.
  function sessionNeedsRefresh(value, now = Date.now()) {
    const parts = String(value || '').split('.');
    try { const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); return p.exp - now < (SESSION_DAYS - 7) * 86_400_000; } catch { return false; }
  }
  const signState = (nonce) => `${nonce}.${hmac('oauth', nonce)}`;
  const checkState = (cookie, queryState) => {
    const [nonce, sig] = String(cookie || '').split('.');
    return Boolean(nonce && sig && eq(sig, hmac('oauth', nonce)) && eq(nonce, queryState));
  };
  // Cada conta tem a própria pasta de projeto (mesmo id em qualquer aparelho).
  const clientIdFor = (email) => sha256(`siart-acct:${normEmail(email)}`).digest('hex').slice(0, 32);

  // ---------- Usuários (um JSON por e-mail) ----------
  const userFile = (email) => path.join(dataDir, 'users', `${sha256(normEmail(email)).digest('hex')}.json`);
  function getUser(email) { try { return JSON.parse(fs.readFileSync(userFile(email), 'utf8')); } catch { return null; } }
  function saveUser(u) {
    const f = userFile(u.email), tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(u), { mode: 0o600 }); fs.renameSync(tmp, f); return u;
  }
  function upsertUser({ email, name = '', picture = '' }) {
    email = normEmail(email);
    if (!EMAIL_RE.test(email)) throw new Error('E-mail inválido.');
    const now = Date.now();
    const u = getUser(email) || { email, plan: 'free', planUntil: 0, period: null, planChosen: false, createdAt: now };
    u.name = String(name || u.name || '').slice(0, 120); u.picture = /^https:\/\//.test(picture) ? picture.slice(0, 500) : (u.picture || ''); u.lastLoginAt = now;
    return saveUser(u);
  }

  // Apelido: como a pessoa quer ser chamada. Só letras, números, espaço e . ' ’ -; até 40 caracteres.
  const cleanNickname = (v) => String(v || '').normalize('NFC').replace(/[^\p{L}\p{N} .'’-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  function setNickname(email, nickname) {
    const u = getUser(email); if (!u) return null;
    const n = cleanNickname(nickname);
    if (n) u.nickname = n; else delete u.nickname;
    saveUser(u); return n;
  }

  // ---------- Google (OAuth 2.0, fluxo de código no servidor) ----------
  const googleId = env.GOOGLE_CLIENT_ID || '', googleSecret = env.GOOGLE_CLIENT_SECRET || '';
  const googleConfigured = Boolean(googleId && googleSecret);
  function googleAuthUrl({ redirectUri, state }) {
    const q = new URLSearchParams({ client_id: googleId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }
  async function googleExchange(code, redirectUri) {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: googleId, client_secret: googleSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.id_token) throw new Error('O Google recusou o login.');
    // O id_token vem direto do Google por HTTPS; ainda assim conferimos destinatário, emissor, validade e e-mail verificado.
    const c = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString('utf8'));
    if (c.aud !== googleId || !/^(https:\/\/)?accounts\.google\.com$/.test(c.iss) || c.exp * 1000 < Date.now() || c.email_verified !== true) throw new Error('Login do Google inválido.');
    return { email: c.email, name: c.name || '', picture: c.picture || '' };
  }

  // ---------- Kiwify ----------
  const kiwifyToken = env.KIWIFY_WEBHOOK_TOKEN || '';
  // A Kiwify assina o corpo com HMAC-SHA1 usando o token do webhook (parâmetro "signature" na URL).
  function verifyKiwifySignature(raw, signature) {
    if (!kiwifyToken || !signature) return false;
    return eq(crypto.createHmac('sha1', kiwifyToken).update(raw).digest('hex'), String(signature));
  }
  const productMap = (() => { try { return JSON.parse(env.KIWIFY_PRODUCT_MAP || '{}'); } catch { return {}; } })();
  // Descobre plano e período pelo mapa de produtos (id -> "pro:monthly") ou pelo nome do produto/oferta.
  function detectPlan(p) {
    const id = String(p?.Product?.product_id || p?.product_id || '');
    if (productMap[id]) { const [plan, period] = String(productMap[id]).split(':'); if (isPlan(plan)) return { plan, period: period === 'yearly' ? 'yearly' : 'monthly' }; }
    const text = [p?.Product?.product_name, p?.Subscription?.plan?.name, p?.product_name, p?.offer_name].filter(Boolean).join(' ').toLowerCase();
    const plan = ['ultra', 'super', 'pro'].find((n) => new RegExp(`\\b${n}\\b`).test(text));
    if (!plan) return null;
    return { plan, period: /anual|annual|year|ano\b|12\s*m/.test(text) ? 'yearly' : 'monthly' };
  }
  const APPROVED = new Set(['order_approved', 'subscription_renewed', 'compra_aprovada', 'subscription_renovada']);
  const ENDED = new Set(['order_refunded', 'chargeback', 'compra_reembolsada']);
  const CANCELED = new Set(['subscription_canceled', 'assinatura_cancelada']);
  function applyKiwify(payload, now = Date.now()) {
    const type = String(payload?.webhook_event_type || payload?.event || '').toLowerCase();
    const email = normEmail(payload?.Customer?.email || payload?.customer?.email);
    if (!EMAIL_RE.test(email)) return { ok: false, reason: 'sem e-mail' };
    const u = getUser(email) || { email, name: payload?.Customer?.full_name || '', plan: 'free', planUntil: 0, period: null, planChosen: false, createdAt: now };
    if (APPROVED.has(type)) {
      const d = detectPlan(payload);
      if (!d) return { ok: false, reason: 'plano não identificado (configure KIWIFY_PRODUCT_MAP)' };
      Object.assign(u, { plan: d.plan, period: d.period, planUntil: now + (d.period === 'yearly' ? 400 : 35) * 86_400_000, canceled: false, planChosen: true });
    } else if (ENDED.has(type)) {
      Object.assign(u, { plan: 'free', planUntil: 0, period: null, canceled: false });
    } else if (CANCELED.has(type)) {
      u.canceled = true; // mantém o acesso até o fim do período já pago
    } else return { ok: true, ignored: type };
    saveUser(u); return { ok: true, email, type, plan: u.plan };
  }

  // ---------- GitHub: token criptografado em repouso (AES-256-GCM) ----------
  const ghKey = crypto.createHash('sha256').update(`gh.${secret}`).digest();
  function encryptToken(token) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', ghKey, iv);
    const ct = Buffer.concat([c.update(token, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  function decryptToken(blob) {
    try {
      const b = Buffer.from(blob, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', ghKey, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    } catch { return ''; }
  }
  const getGithubToken = (email) => { const u = getUser(email); return u && u.github ? decryptToken(u.github.token) : ''; };
  function setGithub(email, token, login) { const u = getUser(email); if (!u) return false; u.github = { token: encryptToken(token), login, at: Date.now() }; saveUser(u); return true; }
  function clearGithub(email) { const u = getUser(email); if (u) { delete u.github; saveUser(u); } }

  // ---------- Suporte ----------
  function saveSupport(email, subject, message) {
    const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    fs.writeFileSync(path.join(dataDir, 'support', `${id}.json`), JSON.stringify({ id, email, subject: String(subject).slice(0, 150), message: String(message).slice(0, 4000), at: new Date().toISOString() }), { mode: 0o600 });
    return id;
  }

  return {
    googleConfigured, googleAuthUrl, googleExchange, signState, checkState,
    signSession, verifySession, sessionNeedsRefresh, setNickname, cleanNickname, clientIdFor, getUser, saveUser, upsertUser, normEmail,
    verifyKiwifySignature, applyKiwify, detectPlan, kiwifyConfigured: Boolean(kiwifyToken),
    encryptToken, decryptToken, getGithubToken, setGithub, clearGithub, saveSupport, PLAN_ORDER,
  };
}

module.exports = { createAccounts, normEmail, EMAIL_RE };
