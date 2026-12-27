/**
 * @file utils/texto.js
 * @description Limpeza de texto vindo das lojas: entidades HTML, etiquetas e
 *              espaços. Usado pelos scrapers e pelo matching de produtos.
 */

const ENTIDADES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', prime: '′', Prime: '″',
  deg: '°', ordm: 'º', ordf: 'ª', reg: '®', trade: '™', copy: '©', times: '×',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  agrave: 'à', acirc: 'â', ecirc: 'ê', ocirc: 'ô', atilde: 'ã', otilde: 'õ', ccedil: 'ç',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  Agrave: 'À', Acirc: 'Â', Ecirc: 'Ê', Ocirc: 'Ô', Atilde: 'Ã', Otilde: 'Õ', Ccedil: 'Ç',
};

/** Converte entidades HTML em caracteres ("85&#8243;" → "85″"). */
function descodificarEntidades(valor) {
  const passo = (texto) => texto.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (original, corpo) => {
    if (corpo[0] !== '#') return ENTIDADES[corpo] ?? original;
    const codigo = /^#x/i.test(corpo) ? parseInt(corpo.slice(2), 16) : parseInt(corpo.slice(1), 10);
    return codigo > 0 && codigo <= 0x10ffff ? String.fromCodePoint(codigo) : original;
  });
  const texto = String(valor ?? '');
  // Algumas lojas codificam duas vezes ("&amp;#8243;").
  return texto.includes('&') ? passo(passo(texto)) : texto;
}

/** Texto pronto a gravar: sem entidades, etiquetas nem espaços repetidos. */
function limparTexto(valor) {
  return descodificarEntidades(valor)
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/[\s\u00a0\u200b]+/g, ' ')
    .trim();
}

/** Minúsculas, sem acentos e com um só tipo de aspas para polegadas. */
function simplificar(valor) {
  return limparTexto(valor)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[″“”„]|''|’’|′′/g, '"')
    .replace(/[–—‑−]/g, '-');
}

module.exports = { descodificarEntidades, limparTexto, simplificar };
