'use strict';
// Structured Output Layer: o modelo escreve texto normal e, quando útil, blocos
//
//   ```siart-ui
//   {"type":"table","props":{...}}
//   ```
//
// Este extrator fica entre o modelo e o navegador: remove os blocos do texto, valida cada um contra o
// registro e entrega só componentes válidos e normalizados (`onComponent`). Bloco inválido, desconhecido,
// grande demais ou acima do limite nunca chega ao navegador; o texto da resposta é sempre preservado.
const crypto = require('node:crypto');
const { validateComponent, LIMITS } = require('./registry');

const FENCE = '```siart-ui';

function createUiExtractor({ onText, onComponent, onError = () => {}, onBlockStart = () => {}, maxComponents = LIMITS.maxComponentsPerMessage, maxBlockChars = LIMITS.maxBlockChars, newId = () => `u${crypto.randomBytes(4).toString('hex')}` }) {
  let mode = 'text';          // 'text' | 'block'
  let buf = '';
  let lineStart = true;       // o próximo caractere de buf começa uma linha?
  let block = '';
  let overflow = false;
  let count = 0;

  const emit = (t) => { if (!t) return; lineStart = t.endsWith('\n'); onText(t); };

  // Quantos caracteres finais de buf podem ser o começo de uma cerca ainda incompleta.
  function holdLength() {
    const max = Math.min(buf.length, FENCE.length - 1);
    for (let k = max; k > 0; k--) {
      const start = buf.length - k;
      const atLine = start === 0 ? lineStart : buf[start - 1] === '\n';
      if (atLine && FENCE.startsWith(buf.slice(start))) return k;
    }
    return 0;
  }
  function findFence() {
    for (let from = 0; ;) {
      const pos = buf.indexOf(FENCE, from);
      if (pos === -1) return -1;
      if (pos === 0 ? lineStart : buf[pos - 1] === '\n') return pos;
      from = pos + 1;
    }
  }

  function finishBlock(raw, truncated) {
    if (overflow || truncated) { onError({ code: overflow ? 'too_large' : 'incomplete', message: overflow ? 'O componente era grande demais e foi descartado.' : 'O componente chegou incompleto e foi descartado.' }); return; }
    let json;
    try { json = JSON.parse(raw); } catch { onError({ code: 'invalid_json', message: 'O componente veio em um formato inválido e foi descartado.' }); return; }
    if (count >= maxComponents) { onError({ code: 'limit', message: `Limite de ${maxComponents} componentes por resposta.` }); return; }
    const r = validateComponent(json);
    if (!r.ok) { onError({ code: r.code || 'invalid_props', type: r.type, message: 'O componente não passou na validação e foi descartado.', detail: r.error }); return; }
    count++;
    onComponent({ id: newId(), type: r.type, props: r.props });
  }

  function pump() {
    for (;;) {
      if (mode === 'text') {
        const idx = findFence();
        if (idx === -1) { const hold = holdLength(); emit(buf.slice(0, buf.length - hold)); buf = buf.slice(buf.length - hold); return; }
        const nl = buf.indexOf('\n', idx);
        if (nl === -1) { emit(buf.slice(0, idx)); buf = buf.slice(idx); return; } // cabeçalho da cerca ainda incompleto
        if (!/^[ \t]*\r?$/.test(buf.slice(idx + FENCE.length, nl))) { // ex.: "```siart-uix": é texto comum
          emit(buf.slice(0, idx + 3)); buf = buf.slice(idx + 3); continue;
        }
        emit(buf.slice(0, idx));
        buf = buf.slice(nl + 1); mode = 'block'; block = ''; overflow = false; lineStart = true;
        onBlockStart();
      } else {
        // procura a linha que fecha o bloco: só "```" (com espaços opcionais)
        const m = /(^|\n)```[ \t]*(\r?\n|$)/.exec(buf);
        if (!m) {
          // sem fechamento ainda: guarda o conteúdo, mantendo uma cauda curta caso o fechamento esteja chegando
          const keep = Math.min(buf.length, 6);
          const take = buf.slice(0, buf.length - keep);
          if (!overflow) { block += take; if (block.length > maxBlockChars) { overflow = true; block = ''; } }
          buf = buf.slice(buf.length - keep);
          return;
        }
        // "```" no fim do buffer sem quebra de linha ainda pode ser o começo de outra coisa; só fecha com \n ou fim do fluxo
        if (m[2] === '' && m.index + m[0].length === buf.length) return;
        const content = buf.slice(0, m.index);
        if (!overflow) { block += content; if (block.length > maxBlockChars) overflow = true; }
        buf = buf.slice(m.index + m[0].length);
        mode = 'text'; lineStart = true;
        finishBlock(block, false); block = '';
      }
    }
  }

  return {
    push(text) { if (typeof text !== 'string' || !text) return; buf += text; pump(); },
    // Fim da resposta: libera o que sobrou. Bloco aberto e sem fechamento é descartado.
    flush() {
      if (mode === 'block') {
        // um fechamento "```" sem quebra de linha no fim do fluxo ainda é um fechamento válido
        const m = /(^|\n)```[ \t]*$/.exec(buf);
        if (m) { if (!overflow) { block += buf.slice(0, m.index); if (block.length > maxBlockChars) overflow = true; } buf = ''; mode = 'text'; finishBlock(block, false); block = ''; return; }
        buf = ''; mode = 'text'; finishBlock('', true); block = ''; return;
      }
      emit(buf); buf = '';
    },
    get count() { return count; },
  };
}

module.exports = { createUiExtractor, FENCE };
