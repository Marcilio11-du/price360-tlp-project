/**
 * @file components/ProductCard.js
 * @description Cartão de produto da listagem: imagem, nome, preço mínimo e
 * lojas. Com duas ou mais lojas mostra também o preço das três mais baratas.
 * O cartão inteiro é uma ligação; o coração é acrescentado por FavoriteButton.js.
 */

import { escapeHtml, formatPrice, plural, productImgHtml } from '../utils.js';

export class ProductCard {
  /**
   * @param {Object}  data - Produto de `/store-products/grouped`
   * @param {number}  data.id
   * @param {string}  data.nome
   * @param {number}  data.preco_min
   * @param {boolean} data.disponivel
   * @param {number}  [data.total_lojas] - Sem valor, o cartão não fala de lojas
   * @param {Array<{ loja_nome: string, preco: number }>} [data.top_lojas]
   * @param {string}  [data.imagem]
   */
  constructor(data) {
    this.data = data;
  }

  /** Preço e lojas de um produto em stock. */
  _precoHTML() {
    const { preco_min, total_lojas, top_lojas = [] } = this.data;
    const varias = total_lojas > 1;
    const unica = total_lojas === 1 && top_lojas[0]?.loja_nome;

    return `
      <p class="product-card__price">
        ${varias ? '<small>desde</small> ' : ''}<strong>${formatPrice(preco_min)}</strong>
      </p>
      ${total_lojas ? `
        <p class="product-card__count">${plural(total_lojas, 'loja')}${unica ? ` · ${escapeHtml(unica)}` : ''}</p>` : ''}
      ${varias && top_lojas.length > 1 ? `
        <ul class="product-card__stores">
          ${top_lojas.map((l) => `
            <li><span>${escapeHtml(l.loja_nome)}</span> <span>${formatPrice(l.preco)}</span></li>`).join('')}
        </ul>` : ''}`;
  }

  /** @returns {string} HTML do cartão */
  render() {
    const { id, nome, imagem, disponivel, preco_min, ultimo_preco_conhecido } = this.data;
    const ultimoPreco = ultimo_preco_conhecido ?? preco_min;

    return `
      <article class="product-card ${disponivel ? '' : 'product-card--esgotado'}" data-produto="${Number(id)}">
        <div class="product-card__media">${productImgHtml(imagem, '', 'product-card__image')}</div>
        <div class="product-card__body">
          <h3 class="product-card__name">
            <a href="#/produto?id=${Number(id)}">${escapeHtml(nome)}</a>
          </h3>
          ${disponivel
            ? this._precoHTML()
            : `<p class="product-card__soldout"><strong>Indisponível</strong>${
                ultimoPreco > 0 ? `, último preço ${formatPrice(ultimoPreco)}` : ''}</p>`}
        </div>
      </article>`;
  }
}

/** HTML de uma lista de produtos. */
export const productCardsHtml = (produtos) => produtos.map((p) => new ProductCard(p).render()).join('');
