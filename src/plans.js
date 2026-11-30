'use strict';
// Planos da Siart: quais modelos cada um libera, limites e preços (em US$).
const PLAN_ORDER = ['free', 'pro', 'super', 'ultra'];

// Plano mínimo para usar cada nível de modelo.
const TIER_PLAN = { basse: 'free', moyenne: 'free', absoluty: 'pro', elysium: 'super', siartcode: 'ultra' };

const PLANS = {
  free:  { id: 'free',  name: 'Free',  tokenMult: 1, maxMessages: 0,   maxTotalChars: 120000, siartCode: false },
  pro:   { id: 'pro',   name: 'Pro',   tokenMult: 1, maxMessages: 0,   maxTotalChars: 120000, siartCode: false },
  super: { id: 'super', name: 'Super', tokenMult: 1, maxMessages: 0,   maxTotalChars: 120000, siartCode: false },
  // Ultra: mais tokens por resposta, conversas mais longas e o Siart Code (agente que trabalha no GitHub do cliente).
  ultra: { id: 'ultra', name: 'Ultra', tokenMult: 2, maxMessages: 100, maxTotalChars: 300000, siartCode: true },
};

const PRICES = {
  free:  { monthly: 0,      yearly: 0 },
  pro:   { monthly: 14.99,  yearly: 52.99 },
  super: { monthly: 51.99,  yearly: 240.99 },
  ultra: { monthly: 174.99, yearly: 730.99 },
};

const isPlan = (p) => PLAN_ORDER.includes(p);
const rank = (p) => Math.max(0, PLAN_ORDER.indexOf(p));
const requiredPlan = (tierId) => TIER_PLAN[tierId] || 'ultra';
const canUseTier = (plan, tierId) => rank(plan) >= rank(requiredPlan(tierId));

// Plano em vigor: se a assinatura venceu, volta para o Free.
function effectivePlan(user, now = Date.now()) {
  if (!user || !isPlan(user.plan) || user.plan === 'free') return 'free';
  return Number(user.planUntil) > now ? user.plan : 'free';
}

module.exports = { PLAN_ORDER, TIER_PLAN, PLANS, PRICES, isPlan, rank, requiredPlan, canUseTier, effectivePlan };
