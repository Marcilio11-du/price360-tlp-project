/**
 * @file components/CatalogStates.js
 * @description Estados sem resultados das listagens: catálogo a ser preenchido
 * pela primeira vez, nenhum resultado e erro com nova tentativa.
 */

import { api } from '../api.js';
import { CATALOG_BOOTSTRAP_NOTICE_HTML, escapeHtml } from '../utils.js';

/** true se as lojas ainda estão a ser lidas pela primeira vez. */
export const catalogoPorPreencher = async () => {
  try {
    return (await api.get('/store-products/catalog-status')).data?.populado === false;
  } catch {
    return false;
  }
};

/** Mensagem centrada; `accao` é HTML já seguro. */
export const estadoHtml = (titulo, texto, accao = '') => `
  <div class="empty-state">
    <h2 class="empty-state__title">${escapeHtml(titulo)}</h2>
    <p class="empty-state__message">${escapeHtml(texto)}</p>
    ${accao}
  </div>`;

/** Mostra a mensagem de catálogo vazio certa para o momento. */
export const mostrarCatalogoVazio = async (el) => {
  el.innerHTML = (await catalogoPorPreencher())
    ? CATALOG_BOOTSTRAP_NOTICE_HTML
    : estadoHtml('Ainda não há produtos', 'Volta daqui a pouco: as lojas são lidas todos os dias.');
};

/** Mostra um erro com o botão "Tentar de novo". */
export const mostrarErro = (el, texto, tentar) => {
  el.innerHTML = estadoHtml('Algo correu mal', texto,
    '<button type="button" class="btn btn--primary js-tentar">Tentar de novo</button>');
  el.querySelector('.js-tentar').addEventListener('click', tentar);
};
