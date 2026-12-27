const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mapearCategoria, CATEGORIAS } = require('../src/utils/categorias');

const casos = [
  ['Smartphone Galaxy A17 5G 4GB 128GB Preto', '/Smartphones e Tablets/Smartphones/Android/', 'Telemóveis'],
  ['Samsung Galaxy A36 5G 8GB RAM + 128GB – Preto', 'Smartphone/Samsung/Samsung Telemóvel', 'Telemóveis'],
  ['Capa Samsung Galaxy A23 – EF-OA235TLEGWW Azul', 'Samsung/Acessórios de Telemovel', 'Acessórios'],
  ['Smart TV Samsung 85&#8243; Crystal UHD 4K U8000H Preto', 'Natal/Televisores/TV &amp; Entretenimento', 'Televisores e Monitores'],
  ['Computador Portátil 15.6" Ryzen 3-7320U 8GB/256GB', '/Informática/Portáteis/Portáteis Casa e Escritório/', 'Computadores'],
  ['Frigorífico Side by Side 578L Preto Samsung', 'Frigoríficos/Natal', 'Electrodomésticos'],
  ['Toner 212X Magenta 10.000 Páginas', '/Informática/Impressão/Toner/', 'Impressão'],
  ['Lança de Alta Pressão Kärcher', 'Natal', 'Outros'],
  ['Artigo sem tipo conhecido', 'Samsung', 'Outros'],
  ['Artigo sem tipo conhecido', 'Samsung/Dvr & Nvr', 'Segurança'],
  ['Arroz Agulha 5kg', null, 'Supermercado'],
  ['Cabo HDMI 2 m', undefined, 'Acessórios'],
];

for (const [name, categoria, esperada] of casos) {
  test(`${name} (${categoria}) → ${esperada}`, () => {
    assert.equal(mapearCategoria({ name, categoria }), esperada);
    assert.ok(CATEGORIAS.includes(esperada));
  });
}

test('marcas e campanhas nunca são categorias', () => {
  for (const c of ['Samsung', 'Apple', 'Natal', 'Liquidação', 'Hisense']) assert.ok(!CATEGORIAS.includes(c));
});
