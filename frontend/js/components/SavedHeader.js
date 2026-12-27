/**
 * @file components/SavedHeader.js
 * @description Topo comum da área "Guardados". Cada separador é uma página
 * com o seu endereço, por isso são ligações e não um tablist.
 */

const SEPARADORES = [
  { rota: '/lista', nome: 'Listas' },
  { rota: '/favoritos', nome: 'Favoritos' },
  { rota: '/alertas', nome: 'Alertas' },
];

/** Páginas da área "Guardados", para a navbar marcar a ligação. */
export const ROTAS_GUARDADOS = SEPARADORES.map(({ rota }) => rota);

/**
 * @param {'/lista'|'/favoritos'|'/alertas'} actual
 * @returns {string}
 */
export const savedHeaderHtml = (actual) => `
  <header class="saved-header">
    <h1>Guardados</h1>
    <nav class="saved-tabs" aria-label="Guardados">
      ${SEPARADORES.map(({ rota, nome }) => `
        <a href="#${rota}" ${rota === actual ? 'aria-current="page"' : ''}>${nome}</a>`).join('')}
    </nav>
  </header>`;
