/**
 * @file components/Loader.js
 * @description Utilitários de estado de carregamento com Skeleton Screens.
 */

export const Loader = {
  render: () => `
    <div class="loader" role="status" aria-label="A carregar">
      <div class="loader__spinner"></div>
    </div>
  `,

  /** Esqueleto com a forma dos cartões de produto. */
  renderSkeleton: (count = 4) =>
    `<div class="skeleton-card" aria-hidden="true">
      <div class="skeleton skeleton--image"></div>
      <div class="skeleton-card__body">
        <div class="skeleton skeleton--title"></div>
        <div class="skeleton skeleton--text"></div>
        <div class="skeleton skeleton--price"></div>
      </div>
    </div>`.repeat(count),

  /** Esqueleto das categorias (etiquetas em linha). */
  renderCategorySkeleton: (count = 8) =>
    '<span class="skeleton skeleton--category" aria-hidden="true"></span>'.repeat(count),
};
