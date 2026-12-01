'use strict';
// Component Registry: a ÚNICA lista de componentes que o modelo pode pedir.
// O modelo escolhe um `type` e envia `props`; quem decide se vale, quanto cabe e o que é descartado é este arquivo.
// Cada componente tem renderizador correspondente em public/genui.js. Não registre aqui um tipo sem renderizador.
const { s, ok, fail } = require('./schema');

const LIMITS = { maxComponentsPerMessage: 3, maxBlockChars: 24_000, maxStateChars: 20_000 };

// ---------- table ----------
const table = {
  type: 'table',
  title: 'Tabela',
  description: 'Tabela organizada para comparar itens ou mostrar dados em linhas e colunas. Prefira a tabela Markdown comum para tabelas pequenas e simples.',
  fields: [
    'title (texto, opcional): título do cartão',
    'caption (texto, opcional): fonte ou observação curta',
    'columns (lista de 1 a 12 textos): rótulos das colunas',
    'rows (lista de 1 a 200 linhas): cada linha é uma lista de células (texto, número, verdadeiro/falso ou vazio) com no máximo uma célula por coluna',
    'illustrative (verdadeiro/falso, opcional): true quando os dados são exemplos inventados',
  ],
  example: { type: 'table', props: { title: 'Planos', columns: ['Plano', 'Preço (US$)'], rows: [['Free', 0], ['Pro', 14.99]], illustrative: true } },
  schema: s.object({
    title: s.string({ max: 120 }),
    caption: s.string({ max: 300 }),
    columns: s.array(s.string({ min: 1, max: 60 }), { min: 1, max: 12 }),
    rows: s.array(s.array(s.cell(), { min: 0, max: 12 }), { min: 1, max: 200 }),
    illustrative: s.boolean(),
  }, { optional: ['title', 'caption', 'illustrative'] }),
  normalize(props) {
    const n = props.columns.length;
    for (const row of props.rows) if (row.length > n) return fail('rows', 'uma linha tem mais células do que colunas');
    return ok({ ...props, rows: props.rows.map((r) => [...r, ...Array(n - r.length).fill('')]), illustrative: props.illustrative === true });
  },
  // table não guarda estado do usuário.
  state: () => ok({}),
};

// ---------- checklist ----------
const checklist = {
  type: 'checklist',
  title: 'Lista de tarefas',
  description: 'Lista de itens que o usuário pode marcar como concluídos (tarefas, passos, roteiro de estudo, compras). O progresso fica salvo na conversa.',
  fields: [
    'title (texto, opcional): título do cartão',
    'items (lista de 1 a 50): cada item tem text (texto, até 200 caracteres), id (texto curto único, opcional) e done (verdadeiro/falso, opcional, padrão falso)',
    'illustrative (verdadeiro/falso, opcional): true quando o conteúdo é só um exemplo',
  ],
  example: { type: 'checklist', props: { title: 'Revisão para a prova', items: [{ text: 'Reler o capítulo 3' }, { text: 'Fazer 10 exercícios', done: true }] } },
  schema: s.object({
    title: s.string({ max: 120 }),
    items: s.array(s.object({
      id: s.string({ min: 1, max: 40, pattern: /^[\w-]+$/ }),
      text: s.string({ min: 1, max: 200 }),
      done: s.boolean(),
    }, { optional: ['id', 'done'] }), { min: 1, max: 50 }),
    illustrative: s.boolean(),
  }, { optional: ['title', 'illustrative'] }),
  normalize(props) {
    const seen = new Set();
    const items = props.items.map((it, i) => {
      let id = it.id && !seen.has(it.id) ? it.id : `i${i + 1}`;
      while (seen.has(id)) id += '_';
      seen.add(id);
      return { id, text: it.text, done: it.done === true };
    });
    return ok({ ...props, items, illustrative: props.illustrative === true });
  },
  // Estado do usuário: { done: { [id]: boolean } }. Só ids que existem no componente.
  state(state, props) {
    const done = {};
    const src = state && typeof state === 'object' && state.done && typeof state.done === 'object' ? state.done : {};
    for (const it of props.items) if (typeof src[it.id] === 'boolean') done[it.id] = src[it.id];
    return ok({ done });
  },
};

const COMPONENTS = new Map([table, checklist].map((c) => [c.type, c]));

// Valida um envelope { type, props } vindo do modelo. Nunca lança.
function validateComponent(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return fail('', 'o bloco deve ser um objeto JSON { "type", "props" }');
  const def = COMPONENTS.get(envelope.type);
  if (!def) return { ok: false, code: 'unknown_type', error: `tipo de componente não permitido: ${String(envelope.type).slice(0, 40)}` };
  const r = def.schema(envelope.props, 'props');
  if (!r.ok) return { ok: false, code: 'invalid_props', type: def.type, error: r.error };
  const n = def.normalize(r.value);
  if (!n.ok) return { ok: false, code: 'invalid_props', type: def.type, error: n.error };
  return { ok: true, type: def.type, props: n.value };
}

// Estado salvo de um componente (marcações do usuário): validado de novo ao restaurar do servidor.
function validateState(type, state, props) {
  const def = COMPONENTS.get(type);
  if (!def) return ok({});
  if (JSON.stringify(state ?? {}).length > LIMITS.maxStateChars) return ok({});
  return def.state(state, props);
}

// Trecho do prompt de sistema gerado a partir do registro: o modelo só conhece o que está registrado.
function describeForPrompt() {
  return [...COMPONENTS.values()].map((c) => `## ${c.type} — ${c.title}\n${c.description}\nCampos de props:\n${c.fields.map((f) => `- ${f}`).join('\n')}\nExemplo:\n\`\`\`siart-ui\n${JSON.stringify(c.example)}\n\`\`\``).join('\n\n');
}

module.exports = { LIMITS, COMPONENTS, validateComponent, validateState, describeForPrompt, types: () => [...COMPONENTS.keys()] };
