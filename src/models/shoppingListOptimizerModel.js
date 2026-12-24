const productShoppingListModel = require("./productShoppingListModel");
const priceComparisonModel = require("./priceComparisonModel");
const { emStock } = require("../services/recomendacao");

/**
 * Compara comprar cada item na loja mais barata com comprar tudo numa só loja.
 * Só conta ofertas em stock; os produtos sem nenhuma ficam fora dos totais e
 * são indicados em `itens_indisponiveis`.
 */
const optimize = async idLista => {
  const products = await productShoppingListModel.findByShoppingListId(idLista);
  // As ofertas vêm por ordem de preço: depois de filtradas, a primeira é a mais barata.
  const itensComOfertas = await Promise.all(products.map(async item => ({ item, ofertas: (await priceComparisonModel.getComparison(item.id_produto)).ofertas.filter(emStock) })));
  const itens = itensComOfertas.filter(({ ofertas }) => ofertas.length).map(({ item, ofertas }) => ({ id_produto: item.id_produto, produto_nome: item.produto_nome, loja_mais_barata: ofertas[0].loja_nome, preco_mais_barato: ofertas[0].preco }));
  const itens_indisponiveis = itensComOfertas.filter(({ ofertas }) => !ofertas.length).map(({ item }) => ({ id_produto: item.id_produto, produto_nome: item.produto_nome }));
  const total_otimizado = itens.reduce((sum, item) => sum + item.preco_mais_barato, 0);
  const candidates = new Map();
  for (const { ofertas } of itensComOfertas) for (const offer of ofertas) candidates.set(offer.id_loja, offer.loja_nome);
  const total_por_loja_unica = [...candidates].map(([id_loja, loja_nome]) => {
    const offers = itensComOfertas.map(({ ofertas }) => ofertas.find(o => o.id_loja === id_loja));
    return offers.every(Boolean) ? { id_loja, loja_nome, total: offers.reduce((sum, offer) => sum + offer.preco, 0) } : null;
  }).filter(Boolean).sort((a,b) => a.total - b.total);
  return { itens, itens_indisponiveis, total_otimizado, total_por_loja_unica, poupanca_estimativa: total_por_loja_unica.length ? total_por_loja_unica[0].total - total_otimizado : null };
};
module.exports = { optimize };
