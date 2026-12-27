/**
 * @file components/PriceSparkline.js
 * @description Linha do preço mais baixo por dia, com o mínimo e o máximo.
 */

import { formatDate, formatPrice } from '../utils.js';

/** @param {{ pontos: Array<{ data: string, preco_min: number }> }} props */
export const PriceSparkline = ({ pontos }) => {
  if (!pontos || pontos.length < 2) {
    return '<p class="history-empty">Ainda não há registos suficientes para mostrar a evolução.</p>';
  }
  const values = pontos.map((p) => Number(p.preco_min));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const coords = values
    .map((v, i) => `${(i / (values.length - 1)) * 100},${max === min ? 50 : 92 - ((v - min) / range) * 84}`)
    .join(' ');
  const quando = formatDate(pontos[values.indexOf(min)].data);

  return `
    <svg class="price-sparkline" viewBox="0 0 100 100" preserveAspectRatio="none" role="img"
         aria-label="Preço mais baixo por dia, entre ${formatPrice(min)} e ${formatPrice(max)}">
      <polyline points="${coords}" fill="none" stroke="currentColor" stroke-width="2.5"
                stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </svg>
    <p class="price-history__range">
      ${max === min
        ? `Sem alterações: <strong>${formatPrice(min)}</strong>`
        : `Mais baixo: <strong>${formatPrice(min)}</strong> (${quando}) · Mais alto: ${formatPrice(max)}`}
    </p>`;
};
