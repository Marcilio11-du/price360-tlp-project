/**
 * @file utils/productMatching.js
 * @description Matching de produtos entre lojas: decisão "é o mesmo produto?"
 *              e índice de procura para o pipeline e o backfill.
 *
 * Regras, por ordem (uma junção errada é pior do que uma junção em falta):
 *   1. Um atributo conhecido dos dois lados e diferente (tipo, marca, modelo,
 *      RAM, armazenamento, polegadas, rede, medidas…) → produtos distintos.
 *   2. Nomes normalizados iguais → mesmo produto.
 *   3. Um conjunto ("TV + Coluna") só é igual a outro com a mesma referência.
 *   4. Código de modelo ou referência em comum → mesmo produto.
 *   5. Mesma chave de atributos (ver productAttributes) → mesmo produto.
 *   6. Tudo o resto → produtos distintos.
 *
 * Cores diferentes do mesmo modelo são UM produto; a cor fica na oferta.
 * A categoria não entra na decisão: cada loja usa as suas.
 */

const { extrairAtributos, TIPOS_COM_COR_LIVRE, CONSUMIVEIS } = require('./productAttributes');
const { limparTexto } = require('./texto');

const NOISE_TOKENS = new Set([
  'de', 'da', 'do', 'das', 'dos', 'com', 'para', 'em', 'e', 'o', 'a', 'os',
  'as', 'um', 'uma', 'the', 'novo', 'nova', 'original', 'kit', 'unidade',
]);

/** Minúsculas, sem acentos, só letras/números/espaços colapsados. */
function normalizeName(value) {
  return limparTexto(value)
    .replace(/\+/g, ' plus ')   // S20+ ≠ S20
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Tokens relevantes do nome (sem palavras de ruído). */
function nameTokens(value) {
  return normalizeName(value)
    .split(' ')
    .filter((t) => t && !NOISE_TOKENS.has(t));
}

/**
 * Assinatura técnica: os grupos numéricos do nome
 * (capacidades, dimensões, voltagens, modelos).
 * "TV Samsung 55 Polegadas" → ["55"] · "iPhone 13 128GB" → ["13","128"]
 */
function signatureTokens(value) {
  return normalizeName(value).match(/\d+(?:[.,]\d+)?/g) || [];
}

/** Aceita nome, {nome, marca, referencia} ou atributos já extraídos. */
const comoAtributos = (v) => (v && typeof v === 'object' && 'nomeNormalizado' in v ? v : extrairAtributos(v));

const diferentes = (x, y) => x !== null && y !== null && x !== y;

/**
 * Primeiro atributo conhecido dos dois lados e diferente, ou null.
 * @returns {string|null} nome do atributo em conflito
 */
function encontrarConflito(entradaA, entradaB) {
  const a = comoAtributos(entradaA);
  const b = comoAtributos(entradaB);
  // As lojas chamam "TV" ou "Monitor" ao mesmo painel: aí decide a referência.
  const ecras = ['tv', 'monitor', 'monitor_interactivo'];
  const mesmoEcra = ecras.includes(a.tipo) && ecras.includes(b.tipo)
    && a.marca === b.marca && a.referencia?.length >= 8 && a.referencia === b.referencia;
  if (!mesmoEcra && diferentes(a.tipo, b.tipo)) return 'tipo';
  for (const campo of ['marca', 'modelo', 'ram', 'armazenamento', 'rede', 'processador', 'condicao', 'conjunto']) {
    if (diferentes(a[campo], b[campo])) return campo;
  }
  // As lojas arredondam o ecrã (13" / 13,6"); 55" e 65" nunca passam daqui.
  if (a.polegadas !== null && b.polegadas !== null && Math.abs(a.polegadas - b.polegadas) >= 1) return 'polegadas';
  // Com o mesmo código longo, "294 L" e "300 L" são só arredondamentos da loja.
  const mesmoCodigo = a.codigos.some((c) => c.length >= 8 && b.codigos.includes(c));
  for (const unidade of mesmoCodigo ? [] : Object.keys(a.medidas)) {
    const outra = b.medidas[unidade];
    if (outra && ![...a.medidas[unidade]].some((v) => outra.has(v))) return `medida (${unidade})`;
  }
  // Nos consumíveis a cor é o próprio produto.
  if (CONSUMIVEIS.has(a.tipo) && diferentes(a.cor, b.cor)) return 'cor';
  return null;
}

/**
 * Samsung publica o mesmo modelo com e sem sufixo de região:
 * "UA75U8000F" e "UA75U8000FUMIC". O código curto tem de acabar em letra,
 * porque essa letra é a geração (U8000F ≠ U8000H).
 */
function mesmoCodigoComRegiao(c1, c2) {
  const [curto, longo] = c1.length <= c2.length ? [c1, c2] : [c2, c1];
  return curto.length >= 7 && /[A-Z]$/.test(curto) && longo.startsWith(curto)
    && /^[A-Z]{2,6}$/.test(longo.slice(curto.length));
}

/**
 * Referências diferentes separam artigos em que a cor não explica a diferença
 * (dois portáteis HP com o mesmo nome e part numbers diferentes).
 */
function referenciasIncompativeis(a, b) {
  const [refA, refB] = [a, b].map((x) => x.referencia || x.referenciaCurta);
  if (!refA || !refB || refA === refB) return false;
  if (TIPOS_COM_COR_LIVRE.has(a.tipo ?? b.tipo)) {
    return a.tipo === 'portatil' && a.marca !== 'apple';
  }
  return true;
}

/** Aparelhos em que o código também muda com a região ("SM-A175FZKNAFB" / "…AFA"). */
const TIPOS_COM_REGIAO = new Set(['telemovel', 'tablet', 'smartwatch', 'portatil']);

/**
 * Nos artigos em que a cor é livre, part numbers diferentes explicam-se por
 * cores diferentes. Se a cor é a mesma, são versões diferentes, mesmo com o
 * nome igual: o rato HP S1000 preto existe como 3CY46PA e como 3CY48PA.
 */
function partNumbersIncompativeis(a, b) {
  if (!TIPOS_COM_COR_LIVRE.has(a.tipo) || TIPOS_COM_REGIAO.has(a.tipo)) return false;
  if (a.cor === null || a.cor !== b.cor) return false;
  const [longosA, longosB] = [a, b].map((x) => x.codigos.filter((c) => c.length >= 7));
  return longosA.length > 0 && longosB.length > 0
    && !longosA.some((x) => longosB.some((y) => x.startsWith(y) || y.startsWith(x)));
}

function temCodigoComum(a, b) {
  // Sem marca dos dois lados, só um código longo é prova suficiente.
  let minimo = a.marca && b.marca ? 4 : 7;
  const samsung = a.marca === 'samsung' && b.marca === 'samsung' && a.tipo !== 'telemovel';
  // "U8000H" existe em vários tamanhos: sem polegadas dos dois lados não chega.
  if (['tv', 'monitor'].includes(a.tipo) && (a.polegadas === null || b.polegadas === null)) minimo = 7;
  const refsDiferentes = referenciasIncompativeis(a, b);
  return a.codigos.some((x) => x.length >= minimo && b.codigos.some((y) => {
    if (x !== y && !(samsung && mesmoCodigoComRegiao(x, y))) return false;
    // "ZC350" com part numbers ZC36-000C… e ZC36-0M0C… são versões distintas; já
    // "UA75U8000F" está contido nas duas referências regionais e serve de prova.
    const comum = x.length <= y.length ? x : y;
    return !refsDiferentes || (a.referencia?.startsWith(comum) && b.referencia?.startsWith(comum));
  }));
}

/**
 * Compara dois artigos e explica a decisão.
 * @param {string|object} entradaA nome, {nome, marca, referencia} ou atributos
 * @param {string|object} entradaB
 * @returns {{ igual: boolean, motivo: string }}
 */
function compararProdutos(entradaA, entradaB) {
  const a = comoAtributos(entradaA);
  const b = comoAtributos(entradaB);
  if (!a.nomeNormalizado || !b.nomeNormalizado) return { igual: false, motivo: 'nome vazio' };

  const conflito = encontrarConflito(a, b);
  if (conflito) return { igual: false, motivo: `${conflito} diferente` };

  if (a.conjunto || b.conjunto) {
    const igual = a.referencia !== null && a.referencia === b.referencia;
    return { igual: igual || a.nomeNormalizado === b.nomeNormalizado, motivo: 'conjunto' };
  }
  if (a.marca && a.tipo && a.marca === b.marca && a.tipo === b.tipo
    && a.referenciaCurta && a.referenciaCurta === b.referenciaCurta) return { igual: true, motivo: 'mesma referência' };
  if (partNumbersIncompativeis(a, b)) return { igual: false, motivo: 'part number diferente na mesma cor' };
  if (temCodigoComum(a, b)) return { igual: true, motivo: 'mesmo código' };
  if (referenciasIncompativeis(a, b)) return { igual: false, motivo: 'referência diferente' };
  if (a.nomeNormalizado === b.nomeNormalizado) return { igual: true, motivo: 'mesmo nome' };
  if (a.chave && a.chave === b.chave) return { igual: true, motivo: 'mesmos atributos' };
  return { igual: false, motivo: 'sem prova suficiente' };
}

/**
 * Decide se dois artigos representam o mesmo produto.
 * @param {string|object} nameA nome ou {nome, marca, referencia}
 * @param {string|object} nameB
 * @returns {boolean}
 */
function areSameProduct(nameA, nameB) {
  return compararProdutos(nameA, nameB).igual;
}

/**
 * Índice de produtos por nome, código e chave. Evita comparar tudo com tudo:
 * só são comparados os produtos que partilham pelo menos uma entrada.
 */
class IndiceProdutos {
  constructor() {
    this.entradas = new Map();   // entrada → Set(id)
    this.produtos = new Map();   // id → { id, descricoes: [atributos] }
    this.comparacoes = 0;
  }

  static entradasDe(a) {
    const lista = [`n:${a.nomeNormalizado}`];
    if (a.chave) lista.push(`k:${a.chave}`);
    if (a.referenciaCurta && a.marca) lista.push(`r:${a.marca}|${a.referenciaCurta}`);
    for (const c of a.codigos) {
      lista.push(`c:${c}`);
      if (a.marca === 'samsung' && c.length >= 7) lista.push(`p:${c.slice(0, 7)}`);
    }
    return lista;
  }

  /** Junta uma descrição (nome do produto ou de uma oferta) a um produto. */
  adicionar(id, entrada) {
    const a = comoAtributos(entrada);
    if (!this.produtos.has(id)) this.produtos.set(id, { id, descricoes: [] });
    this.produtos.get(id).descricoes.push(a);
    for (const e of IndiceProdutos.entradasDe(a)) {
      if (!this.entradas.has(e)) this.entradas.set(e, new Set());
      this.entradas.get(e).add(id);
    }
  }

  /**
   * Id do produto igual à entrada, ou null. Tem de ser igual a uma descrição
   * do produto e não contradizer nenhuma das outras, para que A=B e B=C não
   * arrastem um A≠C.
   */
  procurar(entrada) {
    const a = comoAtributos(entrada);
    const candidatos = new Set();
    for (const e of IndiceProdutos.entradasDe(a)) {
      for (const id of this.entradas.get(e) || []) candidatos.add(id);
    }
    for (const id of [...candidatos].sort((x, y) => x - y)) {
      const { descricoes } = this.produtos.get(id);
      this.comparacoes += descricoes.length;
      if (descricoes.some((d) => areSameProduct(a, d)) && !descricoes.some((d) => encontrarConflito(a, d))) return id;
    }
    return null;
  }
}

module.exports = {
  normalizeName,
  nameTokens,
  signatureTokens,
  areSameProduct,
  compararProdutos,
  encontrarConflito,
  IndiceProdutos,
};
