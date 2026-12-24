/**
 * @file pages/ProductDetailPage.js
 * @description Comparação de um produto: as 3 melhores ofertas com a
 * recomendada em destaque, depois as restantes, o histórico e o alerta.
 *
 * A escolha e os motivos vêm da API (src/services/recomendacao.js); aqui só se
 * decide como mostrar cada caso.
 */

import { api } from '../api.js';
import { auth } from '../auth.js';
import { pedirEntrada } from '../entrada.js';
import { router } from '../router.js';
import { toast } from '../components/Toast.js';
import { Loader } from '../components/Loader.js';
import { PriceSparkline } from '../components/PriceSparkline.js';
import { openAddToListModal } from '../components/ListPicker.js';
import { createFavoriteButton } from '../components/FavoriteButton.js';
import { estadoHtml, mostrarErro } from '../components/CatalogStates.js';
import { check, chevronDown, clock, external, list } from '../components/icons.js';
import { escapeHtml, formatDate, formatPrice, normalizar, productImgHtml, safeUrl } from '../utils.js';

const MAX_DESTAQUE = 3;

/**
 * Situação do produto, a partir da resposta de /compare.
 * @returns {{ titulo: string, texto?: string, aviso?: string, destaque: object[] }}
 */
export const descreverSituacao = ({ ofertas, top_ofertas: top, estatisticas }) => {
  if (!ofertas.length) {
    return { titulo: 'Ainda não há ofertas', texto: 'Nenhuma loja que acompanhamos tem este produto.', destaque: [] };
  }

  if (!estatisticas?.disponivel) {
    const [ultima] = ofertas
      .filter((o) => o.preco > 0)
      .sort((a, b) => new Date(b.data_atualizacao) - new Date(a.data_atualizacao));
    return {
      titulo: 'Indisponível de momento',
      texto: ultima
        ? `Último preço conhecido: ${formatPrice(ultima.preco)}, na ${ultima.loja_nome}, em ${formatDate(ultima.data_atualizacao)}.`
        : 'Está esgotado em todas as lojas que acompanhamos.',
      destaque: [],
    };
  }

  if (!top.length) {
    return {
      titulo: 'Últimos preços conhecidos',
      aviso: 'Preços com mais de 48 horas, confirma na loja.',
      destaque: ofertas.filter((o) => o.disponivel && o.preco > 0).slice(0, MAX_DESTAQUE),
    };
  }

  if (top.length === 1) {
    return {
      titulo: estatisticas.total_lojas === 1 ? 'Disponível numa loja' : 'Só uma loja com preço recente',
      destaque: top,
    };
  }
  return { titulo: `As ${top.length} melhores lojas`, destaque: top };
};

export default class ProductDetailPage {
  constructor(container) { this.container = container; }

  async render() {
    const id = Number(router.getQueryParams().id);
    if (!Number.isInteger(id) || id < 1) {
      this._renderNaoEncontrado();
      return;
    }

    this.container.innerHTML = `<main class="product-detail page-wrapper container">${Loader.render()}</main>`;

    try {
      const [comparison, history] = await Promise.all([
        api.get(`/products/${id}/compare`),
        // Sem histórico a comparação continua a ser útil
        api.get(`/products/${id}/historico-precos`).catch(() => null),
      ]);
      this._renderProduto(comparison.data, history?.data?.pontos || []);
    } catch (error) {
      if (error.status === 404) {
        this._renderNaoEncontrado();
        return;
      }
      mostrarErro(this.container.querySelector('main'), 'Não foi possível carregar os preços.', () => this.render());
    }
  }

  _renderNaoEncontrado() {
    this.container.innerHTML = `
      <main class="product-detail page-wrapper container">
        ${estadoHtml('Produto não encontrado', 'Pode ter sido retirado do catálogo.',
          '<a class="btn btn--primary" href="#/produtos">Ver todos os produtos</a>')}
      </main>`;
  }

  _renderProduto(dados, pontos) {
    const { produto, ofertas } = dados;
    const situacao = descreverSituacao(dados);
    const { titulo, texto, aviso, destaque } = situacao;
    const imagem = [...destaque, ...ofertas].find((o) => safeUrl(o.imagem))?.imagem;
    const temRecomendada = destaque.some((o) => o.recomendada);
    // Os produtos lidos das lojas têm a descrição igual ao nome
    const descricao = normalizar(produto.descricao) !== normalizar(produto.nome) ? produto.descricao : '';

    document.title = `${produto.nome} | Xé Preço`;
    this.container.innerHTML = `
      <main class="product-detail page-wrapper container">
        <div class="detail-top">
          <header class="detail-product">
            <div class="detail-product__media">${productImgHtml(imagem, produto.nome)}</div>
            <div class="detail-product__info">
              <a class="detail-product__category" href="#/produtos?categoria=${Number(produto.id_categoria)}">${escapeHtml(produto.categoria_nome)}</a>
              <h1>${escapeHtml(produto.nome)}</h1>
            </div>
            <div class="detail-product__actions">
              <button type="button" class="btn btn--quiet" id="btn-add-list"><span class="icon">${list}</span>Adicionar à lista</button>
            </div>
          </header>

          <section class="detail-offers" aria-labelledby="titulo-ofertas">
            <h2 id="titulo-ofertas">${titulo}</h2>
            ${texto ? `<p class="detail-offers__text">${escapeHtml(texto)}</p>` : ''}
            ${aviso ? `<p class="notice"><span class="icon">${clock}</span>${aviso}</p>` : ''}
            ${destaque.length ? `<ol class="offers">${destaque.map((o) => this._ofertaHTML(o)).join('')}</ol>` : ''}
            ${temRecomendada ? this._criteriosHTML() : ''}
            ${ofertas.length > destaque.length ? this._todasHTML(ofertas) : ''}
          </section>
        </div>

        ${descricao ? `
          <section class="detail-extra">
            <h2>Sobre o produto</h2>
            <p class="detail-extra__text">${escapeHtml(descricao)}</p>
          </section>` : ''}

        <div class="detail-extras">
          <section class="detail-extra price-history">
            <h2>Evolução do preço</h2>
            ${PriceSparkline({ pontos })}
          </section>
          <section class="detail-extra">
            <h2>Alerta de preço</h2>
            <form id="price-alert-form" class="price-alert-form">
              <label for="preco-alvo">Avisa-me quando custar menos de</label>
              <div>
                <span class="price-alert-form__field">
                  <input id="preco-alvo" name="preco_alvo" type="number" inputmode="decimal" min="1" max="99999999" step="0.01" required>
                  <span aria-hidden="true">Kz</span>
                </span>
                <button class="btn btn--outline">Criar alerta</button>
              </div>
            </form>
          </section>
        </div>
      </main>`;

    this._bind(produto);
  }

  /** Ligação à página do produto na loja; sem URL seguro, ao perfil da loja. */
  _ligacaoHTML(o, classe) {
    const url = safeUrl(o.produto_url);
    const loja = escapeHtml(o.loja_nome);
    return url
      ? `<a class="${classe}" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"
            aria-label="Ver na loja ${loja} (abre noutro separador)">Ver na loja<span class="icon">${external}</span></a>`
      : `<a class="${classe}" href="#/loja?id=${Number(o.id_loja)}" aria-label="Contactos da loja ${loja}">Ver contactos</a>`;
  }

  /** Oferta em destaque. Fora do top 3 não há `motivos`: mostra a data. */
  _ofertaHTML(o) {
    const motivos = o.motivos || [`Preço de ${formatDate(o.data_atualizacao)}`];
    return `
      <li class="offer ${o.recomendada ? 'offer--recommended' : ''}">
        ${o.recomendada ? `<p class="offer__tag"><span class="icon">${check}</span>Recomendada</p>` : ''}
        <div class="offer__store">
          <a href="#/loja?id=${Number(o.id_loja)}">${escapeHtml(o.loja_nome)}</a>
          ${o.cor ? `<span>Cor: ${escapeHtml(o.cor)}</span>` : ''}
        </div>
        <strong class="offer__price">${formatPrice(o.preco)}</strong>
        <ul class="offer__reasons">${motivos.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul>
        ${this._ligacaoHTML(o, `btn offer__go ${o.recomendada ? 'btn--primary' : 'btn--outline'}`)}
      </li>`;
  }

  /** Critérios e pesos de src/services/recomendacao.js. */
  _criteriosHTML() {
    return `
      <details class="disclosure">
        <summary>Como escolhemos<span class="icon">${chevronDown}</span></summary>
        <p>Só entram ofertas em stock, com preço actualizado nas últimas 48 horas. Das 3 mais baratas, recomendamos a que soma mais pontos:</p>
        <ul class="criteria">
          <li><strong>Preço</strong> 60%</li>
          <li><strong>Avaliação da loja</strong> 15%, com 3 ou mais avaliações</li>
          <li><strong>Actualidade do preço</strong> 15%</li>
          <li><strong>Proximidade</strong> 10%, se a loja for no município do teu perfil</li>
        </ul>
        <p>Um critério só conta se houver dados de pelo menos duas lojas. Quando não conta, os outros pesam mais.</p>
      </details>`;
  }

  /** Todas as ofertas, incluindo esgotadas e antigas, por ordem de preço. */
  _todasHTML(ofertas) {
    return `
      <details class="disclosure">
        <summary>Ver todas as ofertas (${ofertas.length})<span class="icon">${chevronDown}</span></summary>
        <ul class="all-offers">
          ${ofertas.map((o) => `
            <li class="${o.disponivel ? '' : 'is-soldout'}">
              <span class="all-offers__store">${escapeHtml(o.loja_nome)}
                <small>${o.disponivel ? '' : 'Esgotado · '}${o.data_atualizacao ? `Preço de ${formatDate(o.data_atualizacao)}` : ''}</small>
              </span>
              <strong>${formatPrice(o.preco)}</strong>
              ${this._ligacaoHTML(o, 'all-offers__go')}
            </li>`).join('')}
        </ul>
      </details>`;
  }

  _bind(produto) {
    const accoes = this.container.querySelector('.detail-product__actions');
    createFavoriteButton(produto.id, produto.nome).then((btn) => accoes.append(btn));

    this.container.querySelector('#btn-add-list').addEventListener('click', () => openAddToListModal(produto.id, produto.nome));

    this.container.querySelector('#price-alert-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const preco = Number(new FormData(e.target).get('preco_alvo'));
      const accao = { tipo: 'alerta', id: produto.id, nome: produto.nome, preco };
      if (!auth.isAuthenticated()) { pedirEntrada(accao); return; }
      try {
        await api.post('/price-alerts', { id_produto: produto.id, preco_alvo: preco });
        toast.success('Alerta guardado.');
        e.target.reset();
      } catch (err) {
        if (err.status === 401) { pedirEntrada(accao, { expirada: true }); return; }
        toast.error('Não foi possível guardar o alerta.');
      }
    });
  }
}
