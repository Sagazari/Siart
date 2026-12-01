'use strict';
// Validador de esquemas mínimo, sem dependências (o projeto não usa npm).
// Cada validador devolve { ok, value } ou { ok:false, error } e SEMPRE copia os dados:
// campos desconhecidos são descartados, strings são limpas e limitadas, nada do modelo é repassado cru.

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g; // mantém \t e \n
const fail = (path, msg) => ({ ok: false, error: `${path || 'valor'}: ${msg}` });
const ok = (value) => ({ ok: true, value });

const string = ({ min = 0, max = 500, trim = true, multiline = false, pattern } = {}) => (v, path) => {
  if (typeof v !== 'string') return fail(path, 'deve ser texto');
  let s = v.replace(CONTROL, '');
  if (!multiline) s = s.replace(/[\r\n\t]+/g, ' ');
  if (trim) s = s.trim();
  if (s.length < min) return fail(path, min === 1 ? 'não pode ficar vazio' : `precisa ter ao menos ${min} caracteres`);
  if (s.length > max) return fail(path, `pode ter no máximo ${max} caracteres`);
  if (pattern && !pattern.test(s)) return fail(path, 'formato inválido');
  return ok(s);
};

const number = ({ min = -1e12, max = 1e12, integer = false } = {}) => (v, path) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fail(path, 'deve ser número');
  if (integer && !Number.isInteger(v)) return fail(path, 'deve ser inteiro');
  if (v < min || v > max) return fail(path, `deve estar entre ${min} e ${max}`);
  return ok(v);
};

const boolean = () => (v, path) => (typeof v === 'boolean' ? ok(v) : fail(path, 'deve ser verdadeiro ou falso'));

const oneOf = (values) => (v, path) => (values.includes(v) ? ok(v) : fail(path, `deve ser um de: ${values.join(', ')}`));

const array = (item, { min = 0, max = 100 } = {}) => (v, path) => {
  if (!Array.isArray(v)) return fail(path, 'deve ser uma lista');
  if (v.length < min) return fail(path, `precisa de ao menos ${min} item(ns)`);
  if (v.length > max) return fail(path, `pode ter no máximo ${max} itens`);
  const out = [];
  for (let i = 0; i < v.length; i++) {
    const r = item(v[i], `${path}[${i}]`);
    if (!r.ok) return r;
    out.push(r.value);
  }
  return ok(out);
};

// shape: { campo: validador }. Campos em `optional` podem faltar (ou ser null). Desconhecidos são ignorados.
const object = (shape, { optional = [] } = {}) => (v, path) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail(path, 'deve ser um objeto');
  const out = {};
  for (const [key, check] of Object.entries(shape)) {
    const val = v[key];
    if (val === undefined || val === null) {
      if (optional.includes(key)) continue;
      return fail(path ? `${path}.${key}` : key, 'campo obrigatório ausente');
    }
    const r = check(val, path ? `${path}.${key}` : key);
    if (!r.ok) return r;
    out[key] = r.value;
  }
  return ok(out);
};

// Célula de tabela: texto, número, booleano ou vazio.
const cell = ({ max = 300 } = {}) => (v, path) => {
  if (v === null || v === undefined) return ok('');
  if (typeof v === 'number') return Number.isFinite(v) ? ok(v) : fail(path, 'número inválido');
  if (typeof v === 'boolean') return ok(v ? 'Sim' : 'Não');
  return string({ max, multiline: false })(v, path);
};

// Atalhos que facilitam escrever os esquemas e, de quebra, usam o mesmo vocabulário no prompt.
const s = { string, number, boolean, oneOf, array, object, cell };
module.exports = { s, ok, fail };
