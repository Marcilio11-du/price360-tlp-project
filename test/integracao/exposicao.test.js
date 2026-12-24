/**
 * O que é público não pode revelar emails nem credenciais.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temBD, arrancarApp, criarCliente } = require('../apoio/ambiente');

test('o frontend não traz credenciais de administração', () => {
  const codigo = fs.readFileSync(path.join(__dirname, '../../frontend/js/pages/LoginPage.js'), 'utf8');
  assert.doesNotMatch(codigo, /ADMIN_PASS|admin@/i);
});

test('as avaliações públicas de uma loja não mostram emails', { skip: !temBD && 'TEST_DB_PORT não definido' }, async (t) => {
  const db = require('../../src/config/db');
  await require('../../src/config/initDatabase').initializeDatabaseSchema();
  const { servidor, base } = await arrancarApp();
  const email = `exposicao-${process.pid}@teste.ao`;
  t.after(async () => {
    await db.query('DELETE FROM Utilizador WHERE email = ?', [email]);
    await new Promise((resolve) => servidor.close(resolve));
    await db.end();
  });

  const [{ insertId }] = await db.query(
    `INSERT INTO Utilizador (p_nome, u_nome, rua, municipio, email, data_nascimento, palavra_passe, genero)
     VALUES ('Ana', 'Teste', 'Rua', 'Luanda', ?, '1990-01-01', 'x', 'outro')`, [email]);
  const [[loja]] = await db.query('SELECT id FROM Loja ORDER BY id LIMIT 1');
  await db.query('INSERT INTO Avaliacao_Loja (id_utilizador, id_loja, nota) VALUES (?, ?, 5)', [insertId, loja.id]);

  const { status, corpo } = await criarCliente(base)('GET', `/stores/${loja.id}/reviews`);
  assert.equal(status, 200);
  assert.ok(corpo.data.avaliacoes.some((a) => a.id_utilizador === insertId));
  assert.ok(!JSON.stringify(corpo).includes(email));
});
