/**
 * O que fica guardado enquanto a pessoa entra: destinos só internos, acções
 * válidas, prazo e uma única execução.
 */

const { describe, test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('acção pendente do login', () => {
  let m;
  const guardado = new Map();

  before(async () => {
    globalThis.sessionStorage = {
      getItem: (k) => guardado.get(k) ?? null,
      setItem: (k, v) => guardado.set(k, String(v)),
      removeItem: (k) => guardado.delete(k),
    };
    // O package.json é CommonJS e o frontend são módulos ES, sem dependências neste caso
    const codigo = fs.readFileSync(path.join(__dirname, '../frontend/js/pendente.js'), 'utf8');
    m = await import(`data:text/javascript,${encodeURIComponent(codigo)}`);
  });
  beforeEach(() => guardado.clear());

  test('só aceita destinos internos conhecidos', () => {
    for (const bom of ['/', '/produto?id=3', '/produtos?q=a%20b', '/lista']) assert.equal(m.destinoSeguro(bom), bom);
    for (const mau of ['//mau.ao', 'https://mau.ao', 'javascript:alert(1)', '/\\mau.ao', '/produto/../../x',
      '/login', '/onboarding', '/autenticacao-social?token=x', '/desconhecida', 'produto', '', null, {}, ['/'],
      `/produtos?q=${'a'.repeat(600)}`]) {
      assert.equal(m.destinoSeguro(mau), null, String(mau));
    }
  });

  test('um destino adulterado em sessionStorage é ignorado', () => {
    m.guardarPendente({ destino: 'https://mau.ao', accao: { tipo: 'apagar-conta', id: 1 } });
    assert.deepEqual(m.lerPendente(), { destino: null, accao: null, expirada: false, posicao: null });
    guardado.set([...guardado.keys()][0], '{isto não é json');
    assert.equal(m.lerPendente(), null);
  });

  test('valida os dados de cada acção', () => {
    const ler = (accao) => { m.guardarPendente({ destino: '/', accao }); return m.lerPendente().accao; };
    assert.deepEqual(ler({ tipo: 'favorito', id: 3, nome: 'A', extra: 1 }), { tipo: 'favorito', id: 3, nome: 'A', remover: false });
    assert.deepEqual(ler({ tipo: 'alerta', id: 3, nome: 'A', preco: '500' }), { tipo: 'alerta', id: 3, nome: 'A', preco: 500 });
    for (const mau of [{ tipo: 'favorito', id: '../users/1' }, { tipo: 'favorito', id: 0 }, { tipo: 'alerta', id: 3, preco: -1 }, { tipo: 'alerta', id: 3 }]) {
      assert.equal(ler(mau), null, JSON.stringify(mau));
    }
  });

  test('é tomada uma única vez', () => {
    m.guardarPendente({ destino: '/produto?id=3', accao: { tipo: 'favorito', id: 3, nome: 'A' } });
    assert.equal(m.tomarPendente().accao.id, 3);
    assert.equal(m.tomarPendente(), null);
  });

  test('expira', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    m.guardarPendente({ destino: '/produto?id=3', accao: null });
    t.mock.timers.tick(m.VALIDADE_MS - 1);
    assert.ok(m.lerPendente());
    t.mock.timers.tick(1);
    assert.equal(m.lerPendente(), null);
  });
});
