const productShoppingListModel = require("./productShoppingListModel");
const priceComparisonModel = require("./priceComparisonModel");
const { emStock } = require("../services/recomendacao");

/** Soma em cêntimos: 0.1 + 0.2 não pode aparecer num total a pagar. */
const somar = (ofertas) => ofertas.reduce((total, { preco }) => total + Math.round(preco * 100), 0) / 100;

/**
 * Ofertas que contam para um produto, com a regra da comparação: em stock e com
 * preço de há 48 horas ou menos. Se só houver preços mais antigos, usam-se esses
 * (`desactualizada`), porque são os últimos conhecidos; nunca se misturam os
 * dois, para um preço antigo não passar à frente de um confirmado.
 * Vêm por ordem de preço; com preços iguais, primeiro a mais recente.
 */
const ofertasQueContam = (ofertas) => {
  const compraveis = ofertas.filter(emStock);
  const recentes = compraveis.filter((o) => !o.desactualizada);
  return (recentes.length ? recentes : compraveis).sort((a, b) =>
    a.preco - b.preco || new Date(b.data_atualizacao) - new Date(a.data_atualizacao) || a.id_loja - b.id_loja);
};

const resumirOferta = (item, oferta) => ({
  id_produto: item.id_produto,
  id_loja: oferta.id_loja,
  loja_nome: oferta.loja_nome,
  preco: oferta.preco,
  produto_url: oferta.produto_url,
  data_atualizacao: oferta.data_atualizacao,
  desactualizada: oferta.desactualizada,
});

/**
 * Compara dividir a lista pelas lojas mais baratas com comprar tudo numa só.
 *
 * Os produtos sem nenhuma oferta em stock vão para `itens_indisponiveis` e ficam
 * fora dos dois totais, para se comparar sempre os mesmos produtos.
 * `total_por_loja_unica` só tem as lojas que vendem todos os outros, da mais
 * barata para a mais cara; `poupanca_estimativa` é a diferença entre a primeira
 * e a divisão (null se nenhuma loja tiver tudo).
 */
const optimize = async (idLista) => {
  const produtos = await productShoppingListModel.findByShoppingListId(idLista);
  const comOfertas = await Promise.all(produtos.map(async (item) => ({
    item,
    ofertas: ofertasQueContam((await priceComparisonModel.getComparison(item.id_produto)).ofertas),
  })));
  const disponiveis = comOfertas.filter(({ ofertas }) => ofertas.length);

  const itens = disponiveis.map(({ item, ofertas: [melhor] }) => ({
    ...resumirOferta(item, melhor),
    produto_nome: item.produto_nome,
    // Nomes usados desde a primeira versão da API
    loja_mais_barata: melhor.loja_nome,
    preco_mais_barato: melhor.preco,
  }));
  const itens_indisponiveis = comOfertas
    .filter(({ ofertas }) => !ofertas.length)
    .map(({ item }) => ({ id_produto: item.id_produto, produto_nome: item.produto_nome }));

  // Uma loja que venda tudo tem de vender o primeiro produto
  const candidatas = new Set((disponiveis[0]?.ofertas || []).map((o) => o.id_loja));
  const total_por_loja_unica = [...candidatas].map((idLoja) => {
    const escolhidas = disponiveis.map(({ item, ofertas }) => {
      const oferta = ofertas.find((o) => o.id_loja === idLoja);
      return oferta && resumirOferta(item, oferta);
    });
    if (!escolhidas.every(Boolean)) return null;
    return { id_loja: idLoja, loja_nome: escolhidas[0].loja_nome, total: somar(escolhidas), itens: escolhidas };
  }).filter(Boolean).sort((a, b) => a.total - b.total);

  const total_otimizado = somar(itens);
  return {
    itens,
    itens_indisponiveis,
    total_otimizado,
    total_por_loja_unica,
    poupanca_estimativa: total_por_loja_unica.length
      ? Math.round((total_por_loja_unica[0].total - total_otimizado) * 100) / 100
      : null,
  };
};

module.exports = { optimize };
