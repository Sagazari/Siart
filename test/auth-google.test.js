'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { signGoogleSession, verifyGoogleSession } = require('../src/auth');

test('sessão Google é assinada, validada, expira e rejeita adulteração', () => {
  const now = 1_800_000_000_000;
  const token = signGoogleSession({ sub: 'google-sub', email: 'cliente@example.com', name: 'Cliente' }, 'secret', now);
  assert.equal(verifyGoogleSession(token, 'secret', now).email, 'cliente@example.com');
  assert.equal(verifyGoogleSession(token, 'wrong-secret', now), null);
  assert.equal(verifyGoogleSession(token + 'x', 'secret', now), null);
  assert.equal(verifyGoogleSession(token, 'secret', now + 31 * 86400_000), null);
});
