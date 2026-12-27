/**
 * @module models/precoEmStock
 * @description Subquery partilhada por alertas e favoritos: o preço mais baixo a
 * que um produto se compra agora, com a mesma regra da comparação (em stock, com
 * preço, em loja activa). Dá NULL se estiver esgotado em todas as lojas.
 */

/**
 * @param {string} idProduto - Coluna ou marcador (`?`) do id do produto; nunca um
 *   valor vindo do pedido, porque entra directamente no SQL.
 * @returns {string}
 */
const precoMinimoEmStock = (idProduto) => `(
  SELECT MIN(pl.preco) FROM Produto_Loja pl INNER JOIN Loja l ON l.id = pl.id_loja
  WHERE pl.id_produto = ${idProduto} AND pl.quantidade > 0 AND pl.preco > 0
    AND pl.deleted_at IS NULL AND l.deleted_at IS NULL)`;

module.exports = { precoMinimoEmStock };
