'use strict';
// UI Renderer + Interaction Handler da Generative UI.
// Recebe componentes JÁ validados pelo servidor ({ id, type, props, state }) e os desenha com DOM seguro:
// todo texto entra por textContent (nunca como HTML) e só tipos registrados aqui são desenhados.
// Tipos desconhecidos (por exemplo, de uma versão mais nova) viram um aviso discreto, nunca quebram o chat.
(() => {
  const h = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'text') n.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) if (kid) n.append(kid);
    return n;
  };

  function card(c, kind) {
    const p = c.props || {};
    const head = h('header', { class: 'ui-head' },
      p.title ? h('h3', { class: 'ui-title', text: p.title }) : null,
      p.illustrative ? h('span', { class: 'ui-badge', text: 'Ilustrativo', title: 'Dados de exemplo, não são reais' }) : null);
    const root = h('section', { class: 'ui-card ui-' + kind, 'data-component': c.type, 'aria-label': p.title || (kind === 'table' ? 'Tabela' : 'Lista de tarefas') });
    if (head.childNodes.length) root.append(head);
    return root;
  }

  const RENDERERS = {
    table(c) {
      const p = c.props;
      const root = card(c, 'table');
      const numeric = p.columns.map((_, i) => p.rows.every((r) => r[i] === '' || typeof r[i] === 'number'));
      const fmt = (v) => (typeof v === 'number' ? v.toLocaleString('pt-BR') : String(v));
      const table = h('table', {},
        h('thead', {}, h('tr', {}, p.columns.map((label, i) => h('th', { scope: 'col', class: numeric[i] ? 'num' : '', text: label })))),
        h('tbody', {}, p.rows.map((row) => h('tr', {}, p.columns.map((_, i) => h('td', { class: numeric[i] ? 'num' : '', text: fmt(row[i]) }))))));
      root.append(h('div', { class: 'ui-scroll', tabindex: '0', role: 'region', 'aria-label': 'Tabela rolável' }, table));
      if (p.caption) root.append(h('p', { class: 'ui-caption', text: p.caption }));
      return root;
    },
    checklist(c, ctx) {
      const p = c.props;
      const done = () => (c.state && c.state.done) || {};
      const isDone = (it) => (typeof done()[it.id] === 'boolean' ? done()[it.id] : it.done);
      const root = card(c, 'checklist');
      const label = h('span', { class: 'ui-progress-label' });
      const bar = h('span', { class: 'ui-progress-bar' });
      const progress = h('div', { class: 'ui-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(p.items.length) }, h('span', { class: 'ui-progress-track' }, bar), label);
      const update = () => {
        const n = p.items.filter(isDone).length;
        progress.setAttribute('aria-valuenow', String(n));
        label.textContent = n === p.items.length ? 'Tudo concluído' : n + ' de ' + p.items.length + ' concluídas';
        bar.style.width = Math.round((n / p.items.length) * 100) + '%';
      };
      const list = h('ul', { class: 'ui-list' }, p.items.map((it) => {
        const box = h('input', { type: 'checkbox', id: 'cb-' + c.id + '-' + it.id });
        box.checked = isDone(it);
        const row = h('li', { class: box.checked ? 'is-done' : '' }, h('label', { for: box.id }, box, h('span', { class: 'ui-check', 'aria-hidden': 'true' }), h('span', { class: 'ui-item-text', text: it.text })));
        box.addEventListener('change', () => {
          c.state = { done: { ...done(), [it.id]: box.checked } };
          row.classList.toggle('is-done', box.checked);
          update();
          if (ctx && ctx.onChange) ctx.onChange(c);
        });
        return row;
      }));
      root.append(progress, list);
      update();
      return root;
    },
  };

  // Desenha um componente. Nunca lança: em caso de falha devolve um aviso para o resto do chat continuar funcionando.
  function render(c, ctx = {}) {
    try {
      const fn = c && RENDERERS[c.type];
      if (!fn || !c.props) return h('div', { class: 'ui-note', text: 'Este componente não é compatível com esta versão da Siart.' });
      return fn(c, ctx);
    } catch {
      return h('div', { class: 'ui-note', text: 'Não consegui exibir este componente.' });
    }
  }

  // Versão do componente refletindo as marcações do usuário; vai junto do histórico para o modelo poder atualizá-lo.
  function snapshot(c) {
    const props = JSON.parse(JSON.stringify(c.props || {}));
    if (c.type === 'checklist' && c.state && c.state.done) props.items.forEach((it) => { if (typeof c.state.done[it.id] === 'boolean') it.done = c.state.done[it.id]; });
    return { type: c.type, props };
  }

  window.SiartGenUI = { render, snapshot, types: Object.keys(RENDERERS) };
})();
