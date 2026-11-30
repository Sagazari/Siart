'use strict';
// Ferramentas do Siart Code (plano Ultra): trabalham no GitHub do cliente com o token que ele conectou.
const GH = 'https://api.github.com';
const str = (description) => ({ type: 'string', description });
const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});

const GH_TOOLS = [
  fn('gh_list_repos', 'Lista os repositórios do GitHub do usuário (mais recentes primeiro). Use "query" para filtrar pelo nome.', { query: str('Parte do nome do repositório (opcional)') }),
  fn('gh_get_tree', 'Lista os arquivos de um repositório (opcionalmente só os de uma pasta).', { repo: str('owner/nome'), ref: str('Branch ou commit (padrão: branch principal)'), path: str('Prefixo de pasta (opcional)') }, ['repo']),
  fn('gh_read_file', 'Lê um arquivo de texto de um repositório.', { repo: str('owner/nome'), path: str('Caminho do arquivo'), ref: str('Branch ou commit (padrão: branch principal)') }, ['repo', 'path']),
  fn('gh_commit_files', 'Cria ou atualiza arquivos em uma branch (cria a branch se não existir). A branch precisa começar com "siart/". Cada arquivo vira um commit.', {
    repo: str('owner/nome'), branch: str('Ex.: siart/corrige-login'), base: str('Branch de origem (padrão: branch principal)'), message: str('Mensagem de commit, ex.: "fix: valida e-mail no login"'),
    files: { type: 'array', description: 'Arquivos a gravar (máx. 20)', items: { type: 'object', properties: { path: str('Caminho'), content: str('Conteúdo completo do arquivo') }, required: ['path', 'content'], additionalProperties: false } },
    allow_default_branch: { type: 'boolean', description: 'Só true se o usuário pediu explicitamente para gravar direto na branch principal.' },
  }, ['repo', 'branch', 'message', 'files']),
  fn('gh_open_pr', 'Abre um Pull Request de uma branch "siart/..." para a branch principal (ou outra base).', { repo: str('owner/nome'), head: str('Branch com as mudanças (siart/...)'), base: str('Branch de destino (padrão: principal)'), title: str('Título'), body: str('Descrição: o que mudou, por quê, como testar') }, ['repo', 'head', 'title']),
];
const GH_NAMES = new Set(GH_TOOLS.map((t) => t.function.name));
const GH_MUTATING = new Set(['gh_commit_files', 'gh_open_pr']);

class GhError extends Error {}
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,100}$/;
const MAX_FILE = 200_000;

function needRepo(a) { if (typeof a.repo !== 'string' || !REPO_RE.test(a.repo)) throw new GhError('Repositório inválido. Use o formato owner/nome.'); return a.repo; }
function needBranch(b, label = 'branch') { if (typeof b !== 'string' || !BRANCH_RE.test(b) || b.includes('..') || b.startsWith('/') || b.endsWith('/') || b.endsWith('.lock')) throw new GhError(`Nome de ${label} inválido.`); return b; }
function needPath(p) {
  if (typeof p !== 'string' || !p || p.length > 300 || p.includes('\\') || p.startsWith('/') || p.split('/').some((s) => s === '..' || s === '' || s === '.git')) throw new GhError(`Caminho inválido: ${String(p).slice(0, 80)}`);
  return p;
}
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

async function api(token, method, path, body) {
  const res = await fetch(GH + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Siart-AI', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* corpo não-JSON */ }
  if (!res.ok) { const e = new GhError(`GitHub ${res.status}: ${(json && json.message) || text.slice(0, 160)}`); e.status = res.status; throw e; }
  return json;
}

async function defaultBranch(token, repo) { return (await api(token, 'GET', `/repos/${repo}`)).default_branch; }

// Valida o token e devolve o login do dono.
async function whoami(token) { const u = await api(token, 'GET', '/user'); return { login: u.login, name: u.name || '' }; }

async function runGithubTool(token, name, args = {}) {
  if (!token) return { ok: false, error: 'GitHub não conectado. Peça ao usuário para conectar o token em Configurações > Conta > GitHub.' };
  try {
    switch (name) {
      case 'gh_list_repos': {
        const list = await api(token, 'GET', '/user/repos?per_page=60&sort=pushed&affiliation=owner,collaborator,organization_member');
        const q = typeof args.query === 'string' ? args.query.toLowerCase() : '';
        const repos = list.filter((r) => !q || r.full_name.toLowerCase().includes(q)).slice(0, 40)
          .map((r) => ({ repo: r.full_name, private: r.private, default_branch: r.default_branch, description: (r.description || '').slice(0, 120), pushed_at: r.pushed_at }));
        return { ok: true, repos };
      }
      case 'gh_get_tree': {
        const repo = needRepo(args);
        const ref = args.ref ? needBranch(args.ref, 'ref') : await defaultBranch(token, repo);
        const t = await api(token, 'GET', `/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
        const prefix = typeof args.path === 'string' ? args.path.replace(/^\/+/, '') : '';
        const files = t.tree.filter((e) => e.type === 'blob' && e.path.startsWith(prefix));
        return { ok: true, ref, total: files.length, truncated: files.length > 400 || Boolean(t.truncated), files: files.slice(0, 400).map((e) => ({ path: e.path, bytes: e.size })) };
      }
      case 'gh_read_file': {
        const repo = needRepo(args); const p = needPath(args.path);
        const ref = args.ref ? needBranch(args.ref, 'ref') : '';
        const r = await api(token, 'GET', `/repos/${repo}/contents/${encPath(p)}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
        if (Array.isArray(r)) return { ok: true, directory: true, entries: r.slice(0, 200).map((e) => ({ path: e.path, type: e.type })) };
        if (r.size > MAX_FILE || r.encoding !== 'base64') return { ok: false, error: 'Arquivo grande demais ou não é texto.' };
        const content = Buffer.from(r.content, 'base64').toString('utf8');
        return { ok: true, path: r.path, sha: r.sha, content: content.slice(0, 20000), truncated: content.length > 20000 };
      }
      case 'gh_commit_files': {
        const repo = needRepo(args); const branch = needBranch(args.branch);
        if (typeof args.message !== 'string' || !args.message.trim()) throw new GhError('Mensagem de commit obrigatória.');
        if (!Array.isArray(args.files) || !args.files.length || args.files.length > 20) throw new GhError('Envie de 1 a 20 arquivos.');
        const def = await defaultBranch(token, repo);
        const direct = branch === def;
        if (direct && args.allow_default_branch !== true) throw new GhError(`Gravar direto em "${def}" não é permitido. Use uma branch "siart/..." e abra um Pull Request.`);
        if (!direct && !branch.startsWith('siart/')) throw new GhError('A branch precisa começar com "siart/".');
        const files = args.files.map((f) => {
          if (!f || typeof f.content !== 'string') throw new GhError('Cada arquivo precisa de path e content.');
          if (f.content.length > MAX_FILE) throw new GhError(`Arquivo grande demais: ${f.path}`);
          return { path: needPath(f.path), content: f.content };
        });
        if (!direct) {
          try { await api(token, 'GET', `/repos/${repo}/git/ref/heads/${encPath(branch)}`); }
          catch (e) {
            if (e.status !== 404) throw e;
            const base = args.base ? needBranch(args.base, 'base') : def;
            const baseRef = await api(token, 'GET', `/repos/${repo}/git/ref/heads/${encPath(base)}`);
            await api(token, 'POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseRef.object.sha });
          }
        }
        const commits = [];
        for (const f of files) {
          let sha;
          try { sha = (await api(token, 'GET', `/repos/${repo}/contents/${encPath(f.path)}?ref=${encodeURIComponent(branch)}`)).sha; } catch (e) { if (e.status !== 404) throw e; }
          const r = await api(token, 'PUT', `/repos/${repo}/contents/${encPath(f.path)}`, { message: args.message.slice(0, 200), content: Buffer.from(f.content, 'utf8').toString('base64'), branch, ...(sha ? { sha } : {}) });
          commits.push({ path: f.path, commit: r.commit.sha.slice(0, 7), url: r.commit.html_url });
        }
        return { ok: true, repo, branch, commits };
      }
      case 'gh_open_pr': {
        const repo = needRepo(args); const head = needBranch(args.head, 'head');
        if (!head.startsWith('siart/')) throw new GhError('A branch de origem precisa começar com "siart/".');
        if (typeof args.title !== 'string' || !args.title.trim()) throw new GhError('Título obrigatório.');
        const base = args.base ? needBranch(args.base, 'base') : await defaultBranch(token, repo);
        const pr = await api(token, 'POST', `/repos/${repo}/pulls`, { title: args.title.slice(0, 200), head, base, body: typeof args.body === 'string' ? args.body.slice(0, 6000) : '' });
        return { ok: true, number: pr.number, url: pr.html_url };
      }
      default: return { ok: false, error: `Ferramenta desconhecida: ${name}.` };
    }
  } catch (e) {
    if (e instanceof GhError) return { ok: false, error: e.message };
    return { ok: false, error: 'Não consegui falar com o GitHub agora.' };
  }
}

module.exports = { GH_TOOLS, GH_NAMES, GH_MUTATING, runGithubTool, whoami, GhError };
