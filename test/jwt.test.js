const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MODULO = path.join(__dirname, '../src/config/jwt.js');

/** Carrega o módulo num processo à parte com o ambiente indicado. */
const carregar = (ambiente) => {
  const { JWT_SECRET, NODE_ENV, ...resto } = process.env;
  return spawnSync(process.execPath, ['-e', `
    const { signToken, verifyToken } = require(${JSON.stringify(MODULO)});
    verifyToken(signToken({ id: 1 }));
    const jwt = require(${JSON.stringify(require.resolve('jsonwebtoken'))});
    try { verifyToken(jwt.sign({ id: 1, role: 'admin' }, 'dev_secret_change_in_production')); process.exit(9); }
    catch (e) { if (e.name !== 'JsonWebTokenError') throw e; }
  `], { env: { ...resto, ...ambiente }, encoding: 'utf8' });
};

test('sem JWT_SECRET usa um segredo aleatório e recusa o antigo segredo público', () => {
  const r = carregar({});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /AVISO/);
});

test('em produção recusa arrancar sem segredo ou com o valor de exemplo', () => {
  assert.equal(carregar({ NODE_ENV: 'production' }).status, 1);
  assert.equal(carregar({ NODE_ENV: 'production', JWT_SECRET: 'troque_este_valor_por_um_seguro' }).status, 1);
  assert.equal(carregar({ NODE_ENV: 'production', JWT_SECRET: 'um-segredo-proprio' }).status, 0);
});
