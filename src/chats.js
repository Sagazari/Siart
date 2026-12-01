'use strict';
// Conversas por conta: guardadas no servidor (DATA_DIR/chats/<id-da-conta>.json) para acompanhar a pessoa
// em qualquer aparelho e sobreviver à troca de conta no mesmo navegador. O que chega do navegador é
// reconstruído campo a campo (lista de permissões); imagens anexadas não são guardadas aqui.
const fs = require('node:fs');
const path = require('node:path');
const { validateComponent, validateState } = require('./ui/registry');

const LIMITS = { maxChats: 500, maxMessages: 200, maxContent: 100_000, maxBytes: 6 * 1024 * 1024, maxTombstones: 300 };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const ID_RE = /^[\w-]{1,64}$/;

function cleanMessage(m) {
  if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
  const out = { role: m.role, content: str(m.content, LIMITS.maxContent) };
  if (m.completed === true) out.completed = true;
  if (m.stopped === true) out.stopped = true;
  if (typeof m.error === 'string') out.error = str(m.error, 300);
  if (Array.isArray(m.attachments)) out.attachments = m.attachments.slice(0, 6).map((a) => ({ name: str(a && a.name, 200), type: str(a && a.type, 100), dataUrl: null }));
  if (Array.isArray(m.artifacts)) out.artifacts = m.artifacts.slice(0, 20).filter((a) => a && typeof a.path === 'string').map((a) => ({ path: str(a.path, 300), kind: ['html', 'pdf', 'file'].includes(a.kind) ? a.kind : 'file' }));
  if (Array.isArray(m.activities)) out.activities = m.activities.slice(0, 30).map((a) => ({ label: str(a && a.label, 200), tool: str(a && a.tool, 60), detail: str(a && a.detail, 200), status: ['done', 'failed'].includes(a && a.status) ? a.status : 'done' }));
  // Componentes interativos: o que foi salvo é validado de novo, como se viesse do modelo.
  if (Array.isArray(m.ui)) {
    out.ui = [];
    for (const c of m.ui.slice(0, 6)) {
      const r = validateComponent({ type: c && c.type, props: c && c.props });
      if (!r.ok || !ID_RE.test(String(c.id || ''))) continue;
      const st = validateState(r.type, c.state, r.props);
      out.ui.push({ id: c.id, type: r.type, props: r.props, state: st.ok ? st.value : {} });
    }
  }
  if (typeof m.uiErrors === 'number') out.uiErrors = Math.max(0, Math.min(10, Math.floor(m.uiErrors)));
  return out;
}

function sanitizeStore(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.chats)) return null;
  const chats = [];
  for (const c of body.chats.slice(0, LIMITS.maxChats)) {
    if (!c || !ID_RE.test(String(c.id || '')) || !Array.isArray(c.messages)) continue;
    const messages = c.messages.slice(-LIMITS.maxMessages).map(cleanMessage).filter(Boolean);
    chats.push({ id: c.id, title: str(c.title, 120) || 'Nova conversa', updatedAt: Number.isFinite(c.updatedAt) ? c.updatedAt : 0, messages });
  }
  const deleted = {};
  if (body.deleted && typeof body.deleted === 'object') {
    for (const [id, ts] of Object.entries(body.deleted).sort((a, b) => b[1] - a[1]).slice(0, LIMITS.maxTombstones)) if (ID_RE.test(id) && Number.isFinite(ts)) deleted[id] = ts;
  }
  const activeId = typeof body.activeId === 'string' && chats.some((c) => c.id === body.activeId) ? body.activeId : null;
  return { chats, activeId, deleted };
}

function createChatStore(dataDir) {
  const dir = path.join(dataDir, 'chats');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = (cid) => { if (!/^[a-f0-9]{32}$/.test(cid)) throw new Error('id inválido'); return path.join(dir, `${cid}.json`); };
  return {
    read(cid) {
      try { return sanitizeStore(JSON.parse(fs.readFileSync(file(cid), 'utf8'))) || { chats: [], activeId: null, deleted: {} }; }
      catch { return { chats: [], activeId: null, deleted: {} }; }
    },
    write(cid, store) {
      const data = JSON.stringify({ ...store, savedAt: Date.now() });
      if (Buffer.byteLength(data) > LIMITS.maxBytes) return false;
      const f = file(cid), tmp = `${f}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, data, { mode: 0o600 }); fs.renameSync(tmp, f);
      return true;
    },
  };
}

module.exports = { sanitizeStore, createChatStore, LIMITS };
