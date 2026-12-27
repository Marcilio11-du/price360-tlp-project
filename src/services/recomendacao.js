/**
 * @module services/recomendacao
 * @description Escolhe o top 3 de ofertas de um produto e a oferta recomendada.
 * Função pura: não acede à BD nem ao relógio; recebe tudo por argumento.
 *
 * Regras:
 *  - Elegível: em stock, com preço e actualizada há 48 horas ou menos.
 *  - Top 3: as três elegíveis mais baratas. A recomendada é, dentro do top 3, a
 *    de maior pontuação; em empate ganha a mais barata.
 *  - Com menos de duas elegíveis não há recomendada: não há o que comparar.
 *
 * Critérios sem dados (avaliação e proximidade):
 *  - Só contam se pelo menos duas ofertas do top 3 tiverem o dado. Caso
 *    contrário saem para TODAS e os pesos restantes são reajustados por igual.
 *  - Se contarem, a oferta sem o dado recebe o valor mais baixo entre as que o
 *    têm. Assim, não ter avaliações nunca vale mais do que as ter, mas também
 *    não é tratado como a pior nota possível. Reajustar os pesos só para essa
 *    oferta (a alternativa óbvia) deixava-a passar à frente de lojas avaliadas.
 *  - Este valor serve só para ordenar: nunca é devolvido nem usado nos motivos.
 */

const { simplificar } = require('../utils/texto');

/** Pesos da recomendação, em pontos. Único sítio onde se definem. */
const PESOS = Object.freeze({ preco: 60, avaliacao: 15, actualidade: 15, proximidade: 10 });
/** Idade máxima de um preço para ser recomendado (inclusive). */
const HORAS_VALIDADE = 48;
/** Com menos avaliações do que isto, a média não é representativa. */
const MIN_AVALIACOES = 3;
const TAMANHO_TOP = 3;

const MS_HORA = 3600000;
/** Diferenças de pontuação abaixo disto são ruído de vírgula flutuante. */
const MARGEM = 1e-9;

/** Tem stock e preço: pode ser comprada. */
const emStock = (oferta) => Number(oferta.quantidade) > 0 && Number(oferta.preco) > 0;

/** Idade do preço em horas; Infinity se a data não for conhecida. */
const idadeEmHoras = (oferta, agora) => {
  if (!oferta.data_atualizacao) return Infinity;
  const idade = (new Date(agora) - new Date(oferta.data_atualizacao)) / MS_HORA;
  return Number.isNaN(idade) ? Infinity : Math.max(0, idade);
};

const estaDesactualizada = (oferta, agora) => idadeEmHoras(oferta, agora) > HORAS_VALIDADE;

/**
 * Município da loja, ou null se não for realmente conhecido. As lojas de
 * scraping são criadas com "Luanda" e a morada "Luanda, Angola" por defeito
 * (DatabaseUpsert, initDatabase e seed): é um valor de preenchimento e não conta
 * como proximidade até alguém registar a morada verdadeira.
 */
const municipioConhecido = ({ municipio, endereco }) => {
  const nome = simplificar(municipio);
  if (!nome || (nome === 'luanda' && simplificar(endereco) === 'luanda, angola')) return null;
  return String(municipio).trim();
};

/** Mais barata primeiro; com o mesmo preço, a mais recente; depois o id da loja. */
const compararPreco = (a, b) =>
  a.preco - b.preco || a.idade - b.idade || Number(a.id_loja) - Number(b.id_loja);

/** Valor de 0 a 1 de cada critério; null quando não há dados. */
const avaliarCriterios = (oferta, precoMinimo, municipioUtilizador) => ({
  preco: precoMinimo / oferta.preco,
  avaliacao: oferta.avaliada ? (Number(oferta.avaliacao_media) - 1) / 4 : null,
  actualidade: 1 - oferta.idade / HORAS_VALIDADE,
  proximidade: municipioUtilizador && oferta.municipio
    ? Number(simplificar(oferta.municipio) === municipioUtilizador)
    : null,
});

/** Preenche `valores` (critérios comparáveis) e `pontuacao` em cada oferta. */
const pontuar = (ofertas) => {
  const minimos = {};
  let pesoTotal = 0;
  for (const criterio of Object.keys(PESOS)) {
    const conhecidos = ofertas.map((o) => o.criterios[criterio]).filter((v) => v !== null);
    if (conhecidos.length < Math.min(2, ofertas.length)) continue;
    minimos[criterio] = Math.min(...conhecidos);
    pesoTotal += PESOS[criterio];
  }
  for (const oferta of ofertas) {
    oferta.valores = {};
    let soma = 0;
    for (const criterio of Object.keys(minimos)) {
      oferta.valores[criterio] = oferta.criterios[criterio] ?? minimos[criterio];
      soma += PESOS[criterio] * oferta.valores[criterio];
    }
    oferta.pontuacao = soma / pesoTotal;
  }
};

/** Formata kwanzas como o site: 2000 → "2.000 Kz", 1500.5 → "1.500,50 Kz". */
const formatarKz = (valor) => {
  const [inteiro, decimais] = Number(valor).toFixed(2).split('.');
  const milhares = inteiro.replace(/\B(?=(\d{3})+$)/g, '.');
  return `${milhares}${decimais === '00' ? '' : `,${decimais}`} Kz`;
};

const descreverIdade = (horas) => {
  const h = Math.floor(horas);
  if (h < 1) return 'Actualizado há menos de 1 hora';
  return `Actualizado há ${h} ${h === 1 ? 'hora' : 'horas'}`;
};

/** A maior vantagem da recomendada sobre a mais barata, em palavras. */
const descreverVantagem = (oferta, maisBarata) => {
  const frases = {
    avaliacao: maisBarata.avaliada ? 'com melhor avaliação' : 'com avaliações de clientes',
    actualidade: 'com preço mais recente',
    proximidade: 'no teu município',
  };
  const [melhor] = Object.keys(frases)
    .map((c) => [c, PESOS[c] * ((oferta.valores[c] ?? 0) - (maisBarata.valores[c] ?? 0))])
    .sort((a, b) => b[1] - a[1]);
  return frases[melhor[0]];
};

/** Razões curtas e verdadeiras, só com dados desta oferta e das comparadas. */
const descrever = (oferta, top, { recomendada, haMaisBarataAntiga, municipioUtilizador }) => {
  const motivos = [];
  const [maisBarata] = top;
  // Em cêntimos, para não mostrar restos de vírgula flutuante
  const diferenca = Math.round((oferta.preco - maisBarata.preco) * 100) / 100;

  if (top.length > 1) {
    if (diferenca > 0) {
      const extra = `Mais ${formatarKz(diferenca)}`;
      motivos.push(recomendada
        ? `${extra}, mas ${descreverVantagem(oferta, maisBarata)}`
        : `${extra} do que a mais barata`);
    } else {
      const repetido = top.some((o) => o !== oferta && o.preco === oferta.preco);
      const base = haMaisBarataAntiga ? 'Preço mais baixo entre os recentes' : 'Preço mais baixo';
      motivos.push(repetido ? `${base}, igual noutra loja` : base);
    }
  }
  if (oferta.criterios.proximidade === 1 && municipioUtilizador && !motivos[0]?.endsWith('no teu município')) {
    motivos.push('Loja no teu município');
  }
  if (oferta.avaliada) {
    const media = Number(oferta.avaliacao_media).toFixed(1).replace('.', ',');
    motivos.push(`Loja avaliada em ${media} de 5 (${oferta.total_avaliacoes} avaliações)`);
  }
  motivos.push(descreverIdade(oferta.idade));
  return motivos;
};

/**
 * Escolhe o top 3 e a oferta recomendada.
 *
 * @param {Array<object>} ofertas - Ofertas de um produto: id_loja, preco,
 *   quantidade, data_atualizacao, avaliacao_media, total_avaliacoes, municipio e
 *   endereco (da loja). Os outros campos são preservados.
 * @param {object} contexto
 * @param {Date|string|number} contexto.agora - Instante de referência.
 * @param {string|null} [contexto.municipio] - Município preferencial do
 *   utilizador autenticado; sem ele, a proximidade não conta.
 * @returns {{ elegiveis: object[], top: object[], recomendada: object|null }}
 *   `elegiveis` por ordem de preço (objectos originais). `top` traz cópias com
 *   `recomendada`, `pontuacao` (0-1) e `motivos`; `recomendada` é uma delas.
 */
const recomendar = (ofertas, { agora, municipio = null }) => {
  const municipioUtilizador = simplificar(municipio) || null;
  const candidatas = ofertas
    .filter((o) => emStock(o) && !estaDesactualizada(o, agora))
    .map((original) => ({
      original,
      id_loja: original.id_loja,
      preco: Number(original.preco),
      idade: idadeEmHoras(original, agora),
      municipio: municipioConhecido(original),
      avaliacao_media: original.avaliacao_media,
      total_avaliacoes: Number(original.total_avaliacoes) || 0,
      avaliada: Number(original.total_avaliacoes) >= MIN_AVALIACOES && Number(original.avaliacao_media) > 0,
    }))
    .sort(compararPreco);

  const elegiveis = candidatas.map((c) => c.original);
  const top = candidatas.slice(0, TAMANHO_TOP);
  if (!top.length) return { elegiveis, top: [], recomendada: null };

  for (const oferta of top) oferta.criterios = avaliarCriterios(oferta, top[0].preco, municipioUtilizador);
  pontuar(top);

  // O top já vem por preço: só uma pontuação realmente maior troca a escolha.
  const escolhida = top.length < 2
    ? null
    : top.reduce((melhor, o) => (o.pontuacao > melhor.pontuacao + MARGEM ? o : melhor));
  const haMaisBarataAntiga = ofertas.some((o) =>
    emStock(o) && Number(o.preco) < top[0].preco && estaDesactualizada(o, agora));

  const resultado = top.map((oferta) => ({
    ...oferta.original,
    recomendada: oferta === escolhida,
    pontuacao: Math.round(oferta.pontuacao * 100) / 100,
    motivos: descrever(oferta, top, { recomendada: oferta === escolhida, haMaisBarataAntiga, municipioUtilizador }),
  }));
  return { elegiveis, top: resultado, recomendada: resultado.find((o) => o.recomendada) || null };
};

module.exports = { recomendar, emStock, estaDesactualizada, municipioConhecido, PESOS, HORAS_VALIDADE, MIN_AVALIACOES };
