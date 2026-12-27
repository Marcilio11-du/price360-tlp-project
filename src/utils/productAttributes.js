/**
 * @file utils/productAttributes.js
 * @description Extrai do nome (e da marca/referência, quando a loja as dá) os
 *              atributos que decidem se dois artigos são o mesmo produto.
 *
 * Um atributo que não se consegue ler fica a `null`. Nunca é adivinhado, com
 * duas excepções documentadas, ambas só para telemóveis:
 *   - Rede: os fabricantes escrevem "5G" no nome da versão 5G quando existe
 *     também uma versão 4G ("Galaxy A17" / "Galaxy A17 5G"). Por isso, sem
 *     indicação, assume-se 4G, a não ser que o modelo só exista em 5G
 *     (MODELOS_SO_5G) ou que a referência Samsung diga qual é.
 *   - RAM dos iPhone: a Apple não a publica nem vende o mesmo modelo com RAM
 *     diferente, por isso é ignorada.
 */

const { simplificar } = require('./texto');

// ─── Vocabulário ────────────────────────────────────────────────────────────

/**
 * Tipos de artigo. Ganha a palavra que aparece primeiro no nome: em
 * "Capa Samsung Galaxy A23" é a capa e não o telemóvel.
 */
const TIPOS = [
  ['telefone_fixo', /telefones? (?:grand?stream|ip|dect|sip|voip|fixo|sem fios)/],
  ['pilha', /pilhas?/],
  ['acessorio', /braceletes?|pulseiras? de (?:nylon|silicone|metal)|cordao de telemovel|starter pack|pack essential|visor de telefone/],
  ['caixa_tv', /box (?:android )?tv|tv ?box|tv (?:mi )?stick|apple ?tv/],
  ['pelicula', /peliculas?|prote(?:c)?tor(?:es)? (?:de |do )?(?:ecra|tela)|vidro temperado/],
  ['capa', /capas?|cases?|estojo/],
  ['cabo', /cabos?/],
  ['powerbank', /power ?banks?|acumulador|bateria externa|banco de energia/],
  ['powerstation', /power ?station/],
  ['carregador', /carregador(?:es)?|adaptador de (?:corrente|tomada)|transformador/],
  ['adaptador', /adaptador(?:es)?|conversor|hub|dongle/],
  ['suporte', /suportes?/],
  ['movel', /movel|moveis|mesa|cadeira/],
  ['bolsa', /mochilas?|bolsas?|malas?|pasta/],
  ['fones', /fones?|auscultador(?:es)?|auriculares|headsets?|headphones?|earbuds?|earphones?|airpods|buds\d*/],
  ['barra_som', /barra de som|sound ?bar/],
  ['coluna', /colunas?|altifalantes?|speakers?/],
  ['microfone', /microfones?/],
  ['extensor', /extensor|extensao/],
  ['tv', /smart ?tv|tv|televisor(?:es)?|televisao/],
  ['monitor_interactivo', /monitor intera(?:c)?tivo|quadro intera(?:c)?tivo/],
  ['monitor', /monitor(?:es)?/],
  ['projector', /proje(?:c)?tor/],
  ['ponto', /relogio de ponto|terminal (?:de )?(?:ponto|biometrico)/],
  ['smartwatch', /smart ?watch|smart ?band|watch|relogio|pulseira/],
  ['tablet', /tablets?|ipad|galaxy tab|tab/],
  ['portatil', /computador portatil|pc portatil|^portatil|laptop|notebook|macbook|chromebook/],
  ['desktop', /computador|desktop|mini pc|imac|workstation|all in one/],
  ['pos', /pos|caixa registradora/],
  ['toner', /toners?/],
  ['tinteiro', /tinteiros?|cartuchos?|garrafa de tinta|tinta/],
  ['fita', /fitas?/],
  ['impressora', /impressoras?|multifunc\w*|scanner|digitalizador/],
  ['papel', /papel|rolos?|resmas?/],
  ['kit', /kits?/],
  ['rato', /ratos?|mouse/],
  ['teclado', /teclados?/],
  ['webcam', /webcams?/],
  ['gravador', /dvr|nvr|xvr|gravador/],
  ['videoporteiro', /video ?porteiros?/],
  ['camara', /camaras?|cameras?/],
  ['leitor', /leitor(?:es)?/],
  ['memoria', /memoria (?:ram|ddr\d)/],
  ['cartao_memoria', /cartao (?:de memoria|micro ?sd|sd)|micro ?sd/],
  ['pen', /pen ?drives?|flash drives?|pen usb/],
  ['disco', /disco|ssd|hdd/],
  ['grafica', /placa (?:grafica|de video)/],
  ['processador', /processador/],
  ['rede', /router|roteador|access point|ponto de acesso|switch|repetidor|modem/],
  ['ups', /ups/],
  ['frigorifico', /frigorificos?|geladeiras?|geleiras?|combinado|mini ?bar/],
  ['arca', /arcas?|congelador(?:es)?/],
  ['lavar_loica', /maquina (?:de )?lavar loica/],
  ['lavar_secar', /maquina (?:automatica )?(?:de )?lavar ?(?:\/|e) ?secar/],
  ['lavar_roupa', /maquina (?:automatica |industrial )?(?:de )?lavar/],
  ['secar_roupa', /maquina (?:de )?secar|secadora/],
  ['fogao', /fogao|fogoes|placa (?:de )?(?:inducao|vitroceramica)/],
  ['microondas', /micro-? ?ondas/],
  ['forno', /fornos?/],
  ['ar_condicionado', /ar condicionado/],
  ['ventoinha', /ventoinhas?|ventilador(?:es)?/],
  ['aspirador', /aspirador(?:es)?/],
  ['pequeno_electro', /chaleira|torradeira|liquidificador(?:a)?|batedeira|fritadeira|cafeteira|ferro (?:de|a)|grelhador|varinha|air ?fryer|bebedouro|dispensador|misturadora|robot de cozinha/],
  ['lampada', /lampadas?|candeeiros?|projector led|foco led/],
  ['consola', /consola|playstation|ps[45]|xbox|nintendo/],
  ['telemovel', /smart ?phones?|telemovel|telemoveis|telefone|celular|iphone|galaxy (?:[asmf]\d+|z ?(?:flip|fold)|note)|redmi (?:note )?[a-z]?\d+|poco [a-z]\d+|google pixel/],
].map(([tipo, re]) => [tipo, new RegExp(`(?<![a-z0-9])(?:${re.source})(?![a-z0-9])`)]);

/** Marcas conhecidas: chave normalizada → palavras que a identificam no nome. */
const MARCAS = {
  apple: ['apple', 'iphone', 'ipad', 'macbook', 'airpods', 'imac'],
  samsung: ['samsung', 'galaxy'],
  xiaomi: ['xiaomi', 'redmi', 'poco'],
  google: ['google pixel'],
  'tp-link': ['tp-link', 'tplink', 'tp link'],
  'd-link': ['d-link', 'dlink'],
  'western digital': ['western digital', 'wd'],
  'oral-b': ['oral-b', 'oral b'],
  hp: ['hp', 'hewlett packard'],
  'green lyca': ['green lyca', 'green lion'],
};
for (const m of ('huawei honor oppo vivo realme motorola nokia itel tecno infinix blackview oneplus '
  + 'sony lg tcl hisense skyworth bruhm clea philips midea haier beko bosch whirlpool hoover ariston candy '
  + 'teka kenwood tefal moulinex rowenta braun remington krups delonghi nespresso indesit electrolux siemens '
  + 'jbl bose marshall anker baseus ugreen ldnio yesido miccell foneng remax hoco borofone oraimo havit jedel '
  + 'dell lenovo asus acer msi toshiba microsoft logitech razer hyperx genius creative trust ngs manhattan '
  + 'aoc benq viewsonic iiyama kingston sandisk seagate crucial lexar adata mikrotik ubiquiti cisco tenda '
  + 'mercusys hikvision dahua ezviz imou zkteco kyocera brother canon epson ricoh xerox lexmark pantum zebra '
  + 'apc casio garmin amazfit fitbit navigator metronic techfuzzion okop ecoflow wintech wintec nintendo '
  + 'gillette mondial taurus cecotec orima jocel becken sharp panasonic hitachi daikin gree').split(' ')) {
  MARCAS[m] ||= [m];
}

const PALAVRAS_DE_MARCA = Object.entries(MARCAS)
  .flatMap(([marca, palavras]) => palavras.map((p) => [marca, p]))
  .map(([marca, p]) => [marca, new RegExp(`(?<![a-z0-9])${p}(?![a-z0-9])`)]);

const SIGLAS = new Set(['hp', 'lg', 'tcl', 'jbl', 'msi', 'aoc', 'ngs', 'apc', 'ldnio']);
const NOMES_DE_MARCA = {
  'tp-link': 'TP-Link', 'd-link': 'D-Link', 'oral-b': 'Oral-B', zkteco: 'ZKTeco',
  benq: 'BenQ', viewsonic: 'ViewSonic', sandisk: 'SanDisk', hyperx: 'HyperX',
  oneplus: 'OnePlus', ecoflow: 'EcoFlow', delonghi: "De'Longhi", mikrotik: 'MikroTik',
};

const CORES = new Set(('preto preta pretos pretas black branco branca white azul blue verde green vermelho vermelha red '
  + 'rosa pink rose cinza cinzento cinzenta grey gray graphite grafite prata prateado prateada silver dourado '
  + 'dourada gold roxo roxa purple violeta violet lilas lavanda lavender laranja orange amarelo amarela yellow '
  + 'castanho castanha brown bege beige creme cream titanio titanium turquesa teal navy marinho coral bronze '
  + 'champagne transparente menta mint midnight starlight estelar ultramarine ultramarino antracite ciano cyan '
  + 'magenta salvia inox blush citrus citrico indigo lavander').split(' '));
/** Só contam como cor ao lado de uma cor ("Azul Escuro", "Mist Blue"). */
const MODIFICADORES_DE_COR = new Set(('escuro escura claro clara profundo profunda deep cosmico cosmic mist nevoa '
  + 'sage celeste ceu sky natural deserto desert light dark intenso jet icy gelo meia noite espacial space sideral cloud palido '
  + 'awesome').split(' '));

/**
 * Artigos em que cores diferentes são variantes do mesmo produto. Os teclados
 * ficam de fora: a referência também distingue a disposição das teclas (PT, FR).
 */
const TIPOS_COM_COR_LIVRE = new Set(['telemovel', 'tablet', 'portatil', 'smartwatch', 'fones', 'coluna',
  'powerbank', 'cabo', 'carregador', 'rato', 'capa', 'consola']);
/** Artigos em que o nome cita modelos de OUTROS aparelhos (compatibilidade). */
const TIPOS_ACESSORIO = new Set(['pelicula', 'capa', 'cabo', 'carregador', 'adaptador', 'suporte', 'bolsa',
  'toner', 'tinteiro', 'fita', 'kit', 'extensor', 'acessorio']);
const CONSUMIVEIS = new Set(['toner', 'tinteiro', 'fita']);

/** Modelos Samsung vendidos só em 5G: a falta de "5G" no nome não diz nada. */
const MODELOS_SO_5G = /^(a(25|26|33|34|35|36|53|54|55|56|57|73)|s(21|22|23|24|25|26)(e|s| .*)?|z (flip|fold) [3-9].*)$/;

const PALAVRAS_NEUTRAS = new Set(('de da do das dos com para em e o a os as um uma the novo nova original '
  + 'dual sim ds nfc ram rom memoria interna armazenamento desbloqueado polegadas ref wifi wi fi').split(' '));

/** Medidas comparáveis: unidade escrita → [unidade base, factor]. */
const UNIDADES = {
  ml: ['l', 0.001], cl: ['l', 0.01], l: ['l', 1], lt: ['l', 1], lts: ['l', 1], litros: ['l', 1], litro: ['l', 1],
  g: ['kg', 0.001], gr: ['kg', 0.001], kg: ['kg', 1], kgs: ['kg', 1],
  mm: ['mm', 1], cm: ['mm', 10], m: ['mm', 1000], mt: ['mm', 1000], metros: ['mm', 1000], metro: ['mm', 1000],
  w: ['w', 1], kw: ['w', 1000], va: ['va', 1], kva: ['va', 1000], mah: ['mah', 1], btu: ['btu', 1], btus: ['btu', 1],
  hz: ['hz', 1], mp: ['mp', 1], ppm: ['ppm', 1],
  'µf': ['uf', 1], 'μf': ['uf', 1], uf: ['uf', 1],
};
const RE_MEDIDA = new RegExp(`(?<![a-z0-9.,])(\\d{1,3}(?:[. ]\\d{3})+|\\d+(?:[.,]\\d+)?) ?(${Object.keys(UNIDADES).sort((a, b) => b.length - a.length).join('|')})(?![a-z0-9])`, 'g');

/** Palavras com letras e números que são especificações e não códigos. */
const RE_ESPECIFICACAO = new RegExp('^(?:'
  + '\\d+(?:gb|tb|mb|mah|wh|w|kw|hz|khz|mhz|ghz|v|va|kva|a|ah|mm|cm|mt?|km|ml|cl|l|lts?|kg|gr?|mg|pol|p|k|mp|mpx|ppm|btus?'
  + '|rms|[gm]bps|[gm]bs|gbits?|dpi|cd|nits|ssd|hdd|ram|rom|bits?|pcs|un|nm|awg|lcd|grs|vac|vdc|tws|em1|in1|fps|db|rpm|gsm|th|nd|portas|canais|litros|metros|anos)'
  + '|\\d+x\\d+.*|x\\d+'
  // Classes de Wi-Fi/powerline, gerações e velocidades de memória: há muitos modelos com a mesma.
  + '|(?:ac|ax|be|av)\\d{3,5}|gen\\d+|cbb\\d+|(?:1[02]\\d00|2[1-9]\\d\\d|3200)(?:aa|[ylrv])'
  + '|(?:hdr|wifi|usb|usbc|ddr|gddr|lpddr|rtx|gtx|rx|windows|win|w|ip|h|bt|pd|qc|mp|cat|rj|hdmi|type|cl|rs|v)\\d{1,4}[a-z]?'
  + '|(?:core)?(?:i|u|r)[3579]\\d*[a-z]{0,2}|ultra[579].*|ryzen\\d.*|n\\d{2,4}|m[1-5]|2k|4k|8k|[2345]g'
  + ')$');

// ─── Extracção ──────────────────────────────────────────────────────────────

const chave = (texto) => simplificar(texto).replace(/[^a-z0-9]+/g, ' ').trim();

/** Parte do nome antes de "para …": o resto descreve compatibilidade. */
const antesDePara = (texto) => {
  const i = texto.search(/ (?:para|p\/|compativel com) /);
  return i > 0 ? texto.slice(0, i) : texto;
};

function lerTipo(texto) {
  const inicio = antesDePara(texto);
  let melhor = null;
  for (const [tipo, re] of TIPOS) {
    const m = re.exec(inicio);
    if (m && (!melhor || m.index < melhor.pos || (m.index === melhor.pos && m[0].length > melhor.tamanho))) {
      melhor = { tipo, pos: m.index, tamanho: m[0].length };
    }
  }
  if (melhor) return melhor.tipo;
  return inicio !== texto ? 'acessorio' : null;
}

/** Marca conhecida que aparece primeiro no texto, ou null. */
function detectarMarca(texto) {
  let melhor = null;
  for (const [marca, re] of PALAVRAS_DE_MARCA) {
    const m = re.exec(texto);
    if (m && (!melhor || m.index < melhor.pos)) melhor = { marca, pos: m.index };
  }
  return melhor?.marca ?? null;
}

function lerMarca(texto, marcaDaLoja, tipo) {
  const campo = simplificar(marcaDaLoja);
  const doCampo = campo ? (detectarMarca(campo) || campo) : null;
  // "Capa Galaxy A71" pode ser de outro fabricante: nos acessórios manda o campo.
  if (doCampo && TIPOS_ACESSORIO.has(tipo)) return doCampo;
  return detectarMarca(antesDePara(texto)) || doCampo;
}

/** Nome da marca pronto a mostrar ("samsung" → "Samsung", "hp" → "HP"). */
function formatarMarca(marca) {
  if (!marca) return null;
  if (NOMES_DE_MARCA[marca]) return NOMES_DE_MARCA[marca];
  if (SIGLAS.has(marca)) return marca.toUpperCase();
  return marca.replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
}

/** RAM e armazenamento em GB. Com valores ambíguos devolve null. */
function lerMemorias(texto, tipo) {
  const emGb = (n, u) => Number(n) * (u === 'tb' ? 1024 : 1);
  // A memória da placa gráfica não é RAM do computador.
  const t = texto
    .replace(/\d+ ?gb ?(?:de )?gddr\d\w*/g, ' ')
    .replace(/((?:rtx|gtx|rx)(?: pro)? ?\d{3,4}(?: ?ti)?) \d+ ?gb(?= .*\d+ ?gb)/g, '$1 ');

  // "4+64" e "12+512" sem unidade só com os tamanhos que se vendem.
  const semUnidade = ['telemovel', 'tablet'].includes(tipo)
    && /(?<![\d.])(\d{1,2}) ?[+/] ?(32|64|128|256|512)(?![\d.]| ?gb)/.exec(t);
  if (semUnidade && Number(semUnidade[1]) < 32) {
    return { ram: Number(semUnidade[1]), armazenamento: Number(semUnidade[2]) };
  }

  const par = /(?<![\d.])(\d{1,2}) ?(?:gb)? ?(?:de )?(?:ram)? ?[/+] ?(\d{2,4}|[1-9](?= ?tb)) ?(gb|tb|ssd)(?![a-z])/.exec(t);
  if (par) {
    const ram = Number(par[1]);
    const armazenamento = emGb(par[2], par[3]);
    if (ram < armazenamento) return { ram, armazenamento };
  }

  let ram = null;
  const outros = [];
  for (const m of t.matchAll(/(?<![\d.,])(\d{1,4}) ?(gb|tb|ssd)(?![a-z])( ?(?:de )?(?:ram|ddr\d|lpddr\d|memoria ram))?/g)) {
    const valor = emGb(m[1], m[2]);
    if (m[3]) ram = valor;
    else if (!outros.includes(valor)) outros.push(valor);
  }
  outros.sort((a, b) => a - b);
  if (tipo === 'memoria') return { ram: ram ?? outros[0] ?? null, armazenamento: null };
  if (ram !== null) return { ram, armazenamento: outros.length === 1 ? outros[0] : null };
  if (outros.length === 2 && outros[0] <= 128) return { ram: outros[0], armazenamento: outros[1] };
  return { ram: null, armazenamento: outros.length === 1 ? outros[0] : null };
}

function lerPolegadas(texto) {
  const m = /(?<![\d.,])(\d{1,3}(?:[.,]\d{1,2})?) ?(?:"|polegadas|pol(?![a-z])|inch)/.exec(texto);
  return m ? Number(m[1].replace(',', '.')) : null;
}

function lerMedidas(texto) {
  const medidas = {};
  for (const m of texto.matchAll(RE_MEDIDA)) {
    const milhares = /^\d{1,3}(?:[. ]\d{3})+$/.test(m[1]);
    const numero = Number(milhares ? m[1].replace(/[. ]/g, '') : m[1].replace(',', '.'));
    const [base, factor] = UNIDADES[m[2]];
    (medidas[base] ||= new Set()).add(Math.round(numero * factor * 1000) / 1000);
  }
  return medidas;
}

function lerProcessador(texto) {
  let m = /(?<![a-z0-9])(i[3579])[- ]?(\d{4,5}[a-z]{0,2}\d?)(?![a-z0-9])/.exec(texto);
  if (m) return `${m[1]}-${m[2]}`;
  m = /(?<![a-z0-9])(?:ultra ?|u)([579])[- ](\d{3}[a-z]{0,2})(?![a-z0-9])/.exec(texto);
  if (m) return `u${m[1]}-${m[2]}`;
  m = /ryzen (?:ai )?([3579])[- ](\d{3,4}[a-z]{0,2})(?![a-z0-9])/.exec(texto);
  if (m) return `r${m[1]}-${m[2]}`;
  m = /(?<![a-z0-9])m([1-6])(?: (pro|max|ultra))?(?![a-z0-9])/.exec(texto);
  if (m && /mac/.test(texto)) return `m${m[1]}${m[2] ? ` ${m[2]}` : ''}`;
  // O MacBook Neo só existe com este processador e as lojas não o escrevem.
  if (/macbook neo/.test(texto)) return 'a18 pro';
  m = /(?<![a-z0-9])(n\d{2,4})(?![a-z0-9])/.exec(texto);
  return m ? m[1] : null;
}

/** Posições das palavras de cor numa lista de palavras. */
function posicoesDeCor(palavras) {
  const eCor = palavras.map((p) => CORES.has(p));
  for (let volta = 0; volta < 2; volta++) {
    palavras.forEach((p, i) => {
      if (!eCor[i] && MODIFICADORES_DE_COR.has(p) && (eCor[i - 1] || eCor[i + 1])) eCor[i] = true;
    });
  }
  return eCor;
}

/** Cor tal como a loja a escreve ("Azul Escuro"), ou null. */
function lerCor(nome) {
  const originais = String(nome).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const eCor = posicoesDeCor(originais.map(chave));
  // Fica o último grupo: a cor vem quase sempre no fim do nome.
  let fim = eCor.lastIndexOf(true);
  if (fim < 0) return null;
  let inicio = fim;
  while (inicio > 0 && eCor[inicio - 1]) inicio--;
  return formatarCor(originais.slice(inicio, fim + 1).join(' '));
}

/** "AZUL ESCURO" → "Azul Escuro" */
const formatarCor = (cor) => String(cor).split(/\s+/).filter(Boolean)
  .map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase()).join(' ');

/** Só nestes o nome do produto fica melhor sem a cor de uma das ofertas. */
const TIPOS_COM_NOME_SEM_COR = new Set(['telemovel', 'tablet', 'portatil', 'smartwatch', 'fones', 'coluna']);

/**
 * Nome do produto sem a cor no fim: "Galaxy A17 128GB – Preto" → "Galaxy A17 128GB".
 * O produto junta várias cores; a de cada oferta fica em Produto_Loja.cor.
 */
function retirarCorDoNome(nome, tipo) {
  if (!TIPOS_COM_NOME_SEM_COR.has(tipo)) return nome;
  const partes = [...String(nome).matchAll(/[\p{L}\p{N}]+/gu)];
  const eCor = posicoesDeCor(partes.map((m) => chave(m[0])));
  let i = partes.length;
  while (i > 0 && eCor[i - 1]) i--;
  if (i === partes.length || i < 2) return nome;
  return nome.slice(0, partes[i].index).replace(/[\s,;(–—-]+$/u, '');
}

/** Modelo de telemóvel Samsung/Apple a partir de regras próprias. */
const RE_GALAXY = /(?<![a-z0-9])(?:galaxy )?(?:z ?(flip|fold) ?(\d)|(note) ?(\d{1,2})|([asmf]) ?(\d{2,3}))(e|s|u)?(?![a-z0-9])(?: ?(\+|plus|ultra|fe|edge|lite|core)(?![a-z0-9]))?/g;
const RE_IPHONE = /iphone ?(\d{1,2}(?:e|c|s)?|se|xr|xs|x|air)(?: ?(pro max|pro|plus|max|mini)(?![a-z0-9]))?/g;

function lerModeloConhecido(texto, marca) {
  if (marca === 'apple') {
    const m = [...texto.matchAll(RE_IPHONE)][0];
    return m ? { modelo: [m[1], m[2]].filter(Boolean).join(' '), re: RE_IPHONE } : null;
  }
  if (marca !== 'samsung') return null;
  const m = [...texto.matchAll(RE_GALAXY)][0];
  if (!m) {
    // Só o código: "Galaxy A065FDS" é o A06 (nas séries A/M/F os dois primeiros algarismos).
    const codigo = /(?<![a-z0-9])(?:sm-?)?([amf]\d{2})[56][a-z]{1,3}(?![a-z0-9])/.exec(texto);
    return codigo ? { modelo: codigo[1], re: null } : null;
  }
  const base = m[1] ? `z ${m[1]} ${m[2]}` : m[3] ? `note ${m[4]}` : `${m[5]}${m[6]}`;
  const sufixo = { u: 'ultra', '+': 'plus' };
  const colado = m[7] && m[7] !== 'u' ? m[7] : '';
  const extra = m[7] === 'u' ? 'ultra' : (sufixo[m[8]] || m[8] || '');
  return { modelo: `${base}${colado}${extra ? ` ${extra}` : ''}`, re: RE_GALAXY };
}

function lerRede(texto, referencia, marca, modelo) {
  if (/(?<![a-z0-9])5g(?![a-z0-9])/.test(texto)) return '5g';
  if (/(?<![a-z0-9])(?:4g|lte)(?![a-z0-9])/.test(texto)) return '4g';
  if (marca === 'samsung') {
    // Nas séries A/M/F o último algarismo do modelo indica a rede: A175 = 4G, A176 = 5G.
    const m = /sm-?[amf]\d{2}([56])[a-z]/.exec(`${simplificar(referencia)} ${texto}`);
    if (m) return m[1] === '6' ? '5g' : '4g';
    if (modelo && MODELOS_SO_5G.test(modelo)) return '5g';
  }
  if (marca === 'apple' && modelo) {
    const n = parseInt(modelo, 10);
    if (n >= 12 || modelo === 'air') return '5g';
  }
  return '4g';
}

const TIPOS_COM_TECLAS = new Set(['portatil', 'desktop', 'teclado']);

/** Código sem separadores, sufixo de montagem local (SKD) nem região LG. */
function normalizarCodigo(codigo, tipo) {
  let c = String(codigo || '').toUpperCase().trim()
    .replace(/[-/ ]SKDC?$/, '')
    // A JBL aparece com e sem o prefixo do distribuidor ("AJBLT520…" / "JBLT520…").
    .replace(/^AJBL/, 'JBL');
  // Apple: "MXP63ZM/A" é o MXP63 vendido noutro país. Nos computadores e teclados
  // o sufixo diz também a disposição das teclas, por isso fica.
  if (!TIPOS_COM_TECLAS.has(tipo)) c = c.replace(/^(M[A-Z0-9]{4})[A-Z]{1,2}\/[A-Z]$/, '$1');
  // "DC12V-1.2A" não é "DC12V-12A"; já "36.000" é só um número.
  if (/[A-Z]/.test(c)) c = c.replace(/(\d)[.,](?=\d)/g, '$1P');
  c = c.replace(/[^A-Z0-9]/g, '');
  if (tipo === 'tv') {
    // LG: "OLED55C66LA" é o OLED55C6 e "55NU830B6LA" é o 55NU830, com sufixo de região.
    c = c.replace(/^(OLED\d{2}[A-Z]\d)\d[A-Z]{2}$/, '$1')
      .replace(/^(\d{2}(?:NANO|QNED|NU|UR|UT|UA|UQ|UP|UN)\d{2,3})[A-Z]\d[A-Z]{1,2}$/, '$1');
  }
  return c;
}

/** Um código identifica o modelo se tiver letras e números, ou for um EAN. */
const codigoForte = (c, minimo = 5) =>
  c.length >= minimo && !/^BUND/.test(c)
  && ((/[A-Z]/.test(c) && /\d/.test(c)) || /^\d{8,14}$/.test(c));

/** Referências como "DS-PDB-IN-CEILINGBRK" não têm algarismos mas são únicas. */
const referenciaSoLetras = (ref) => /^[A-Z]{2,}(?:-[A-Z]+){2,}$/i.test(ref) && ref.length >= 12;

const RE_CODIGO_CONSUMIVEL = /^(?:C[BCEFHNZ]|W|Q|TN|DR|TK|MLT|PG|GI|T)\d{2,5}[A-Z]{0,2}$/;

function lerCodigosDoNome(texto, tipo, marca) {
  // Em telemóveis, tablets e portáteis o código do nome não diz a memória.
  if (['telemovel', 'tablet', 'portatil', 'desktop'].includes(tipo)) return [];
  const fonte = TIPOS_ACESSORIO.has(tipo) ? antesDePara(texto) : texto;
  const minimo = tipo === 'tv' ? 4 : 5;
  const codigos = [];
  for (const bruto of fonte.split(/[\s,;()[\]]+/)) {
    const palavra = bruto.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (!/^[a-z0-9][a-z0-9\-/.]*$/.test(palavra)) continue;
    const partes = palavra.split('/');
    if (partes.some((p) => RE_ESPECIFICACAO.test(p.replace(/[^a-z0-9]/g, '')))) continue;
    if (RE_ESPECIFICACAO.test(palavra.replace(/[^a-z0-9]/g, ''))) continue;
    // "M601/M602/M603" é uma lista de aparelhos compatíveis.
    if (partes.length > 1 && partes.every((p) => /\d/.test(p))) continue;
    const c = normalizarCodigo(palavra, tipo);
    if (!codigoForte(c, minimo) || (c.match(/\d/g) || []).length < 2) continue;
    // "U8000" sozinho serve a mais de uma geração (U8000F de 2025, U8000H de 2026).
    if (tipo === 'tv' && marca === 'samsung' && /^[A-Z]{1,3}\d{2,4}$/.test(c)) continue;
    if (CONSUMIVEIS.has(tipo) && !RE_CODIGO_CONSUMIVEL.test(c)) continue;
    codigos.push(c);
  }
  return codigos;
}

/** Palavras que sobram depois de retirar tudo o que já foi interpretado. */
function palavrasRestantes(texto, a, reModelo) {
  let t = texto;
  if (reModelo) t = t.replace(reModelo, ' ');
  t = t
    .replace(/\(?(?:19|20)\d{2}\)/g, ' ')
    .replace(/(?<![a-z0-9])(?:sm-?)?[asmfnx]\d{3}[a-z0-9]{1,3}(?![a-z0-9])/g, a.marca === 'samsung' ? ' ' : '$&')
    .replace(/(?<![\d.,])\d{1,4} ?(?:gb|tb|ssd)(?![a-z])|(?<![\d.,])\d{1,2}(?= ?[/+] ?\d{2,4} ?(?:gb|tb))/g, ' ')
    .replace(/(?<![\d.])\d{1,2} ?[+/] ?(?:32|64|128|256|512)(?![\d.])/g, ' ')
    .replace(/(?<![\d.,])\d{1,3}(?:[.,]\d{1,2})? ?(?:"|polegadas|pol(?![a-z])|inch)/g, ' ')
    .replace(/(?<![a-z0-9])(?:5g|4g|lte)(?![a-z0-9])/g, ' ')
    .replace(RE_MEDIDA, (_, n, u) => ` ${n.replace(',', '.')}${u} `)
    .replace(/(?<=[a-z0-9])\+/g, ' plus ');
  for (const [, re] of PALAVRAS_DE_MARCA.filter(([m]) => m === a.marca)) {
    // "redmi", "macbook" ou "ipad" também dizem o modelo: só sai o nome da marca.
    if (re.source.includes(`)${a.marca}(`) || re.source.includes('galaxy')) t = t.replace(new RegExp(re.source, 'g'), ' ');
  }
  let palavras = t.replace(/[^a-z0-9.]+/g, ' ').split(' ')
    .map((p) => p.replace(/^\.+|\.+$/g, '')).filter(Boolean);
  if (TIPOS_COM_COR_LIVRE.has(a.tipo)) {
    const eCor = posicoesDeCor(palavras);
    palavras = palavras.filter((_, i) => !eCor[i]);
  }
  return [...new Set(palavras.filter((p) => !PALAVRAS_NEUTRAS.has(p)))].sort();
}

const PALAVRAS_DO_TIPO = {
  telemovel: /^(smartphones?|phone|telemovel|telefone|celular|smart)$/,
  tablet: /^(tablets?)$/,
  portatil: /^(computador|portatil|laptop|notebook|pc|ssd|nvme|pcie|intel|amd|core|graphics|fhd|macos)$/,
};

/**
 * Chave de igualdade: dois produtos com a mesma chave são o mesmo artigo.
 * Só existe quando todos os atributos obrigatórios do tipo são conhecidos.
 */
function calcularChave(a, restantes) {
  if (!a.marca || a.conjunto) return null;
  const sobra = restantes.filter((p) => !PALAVRAS_DO_TIPO[a.tipo]?.test(p));

  if (a.tipo === 'telemovel') {
    const modelo = a.modelo || sobra.join(' ');
    if (!modelo || !a.armazenamento || (a.ram === null && a.marca !== 'apple')) return null;
    // Palavras por interpretar ficam na chave: na dúvida, não juntar.
    return ['tel', a.marca, modelo, a.ram ?? '-', a.armazenamento, a.rede, a.condicao, a.modelo ? sobra.join(' ') : ''].join('|');
  }
  if (a.tipo === 'tablet') {
    if (!sobra.length || !a.armazenamento || (a.ram === null && a.marca !== 'apple')) return null;
    return ['tab', a.marca, sobra.join(' '), a.ram ?? '-', a.armazenamento, a.rede, a.polegadas ?? '-', a.condicao].join('|');
  }
  if (a.tipo === 'portatil' || a.tipo === 'desktop') {
    const linha = sobra.filter((p) => !a.processador || !a.processador.replace('-', ' ').split(' ').includes(p));
    if (!linha.length || !a.processador || !a.ram || !a.armazenamento || !a.polegadas) return null;
    const ecra = a.marca === 'apple' ? Math.floor(a.polegadas) : a.polegadas;
    return ['pc', a.marca, linha.join(' '), a.processador, a.ram, a.armazenamento, ecra, a.condicao].join('|');
  }
  // Restantes artigos: exactamente as mesmas palavras, por qualquer ordem.
  if (sobra.length < 2 || !sobra.some((p) => /\d/.test(p))) return null;
  return ['art', a.tipo ?? '-', a.marca, sobra.join(' '), a.ram ?? '-', a.armazenamento ?? '-', a.polegadas ?? '-', a.rede ?? '-', a.condicao].join('|');
}

/**
 * Extrai os atributos de um artigo.
 * @param {string|{nome: string, marca?: string, referencia?: string}} entrada
 * @returns {object} tipo, marca, modelo, ram, armazenamento (GB), polegadas,
 *   rede, processador, medidas, codigos, referencia, cor, condicao, conjunto, chave
 */
function extrairAtributos(entrada) {
  const { nome, marca: marcaDaLoja, referencia } = typeof entrada === 'string' ? { nome: entrada } : (entrada || {});
  const texto = simplificar(nome);
  const tipo = lerTipo(texto);
  const marca = lerMarca(texto, marcaDaLoja, tipo);
  const conhecido = tipo === 'telemovel' ? lerModeloConhecido(texto, marca) : null;
  const { ram, armazenamento } = lerMemorias(texto, tipo);
  const ref = normalizarCodigo(referencia, tipo);

  const a = {
    nomeNormalizado: chave(String(nome || '').replace(/\+/g, ' plus ')),
    tipo,
    marca,
    modelo: conhecido?.modelo ?? null,
    ram: tipo === 'telemovel' && marca === 'apple' ? null : ram,
    armazenamento,
    polegadas: lerPolegadas(texto),
    rede: null,
    processador: ['portatil', 'desktop', 'pos', 'processador'].includes(tipo) ? lerProcessador(texto) : null,
    medidas: lerMedidas(texto),
    referencia: codigoForte(ref) || referenciaSoLetras(String(referencia || '').trim()) ? ref : null,
    // Demasiado curta para valer sozinha ("NA3"); só conta com a mesma marca e tipo.
    referenciaCurta: /^\d{6,}$/.test(ref) || (ref.length >= 3 && /[A-Z]/.test(ref) && /\d/.test(ref)) ? ref : null,
    codigos: [],
    cor: lerCor(nome || ''),
    condicao: /recondicionad|refurbish|\(d\)|(?<![a-z])demo(?![a-z])|expositor|(?<![a-z])usad[oa]|semi-? ?nov|(?<![a-z])swap|open ?box/.test(texto) ? 'usado' : 'novo',
    conjunto: /^BUND/i.test(String(referencia || '').trim())
      || / \+ ?(?!(?:cellular|celular|gps|bluetooth|wi-?fi|rom|ssd|hdd|hdmi|usb|ram)(?![a-z]))[a-z]{3,}/.test(texto)
      || /(?<![a-z])(?:oferta|seguro)(?![a-z])/.test(texto),
  };
  if (tipo === 'telemovel') a.rede = lerRede(texto, referencia, marca, a.modelo);
  else if (tipo === 'tablet' || tipo === 'smartwatch') {
    a.rede = /(?<![a-z0-9])5g(?![a-z0-9])/.test(texto) ? '5g'
      : /(?<![a-z0-9])(?:4g|lte|cellular|celular)(?![a-z0-9])/.test(texto) ? '4g' : 'wifi';
  }
  a.codigos = [...new Set([a.referencia, ...lerCodigosDoNome(texto, tipo, marca)].filter(Boolean))];
  a.chave = calcularChave(a, palavrasRestantes(texto, a, conhecido?.re));
  return a;
}

/** Versões antigas gravavam as duas primeiras palavras do nome como marca. */
const marcaImprovisada = (nome, marca) =>
  marca === String(nome).split(' ').slice(0, 2).join(' ')
  && marca !== formatarMarca(detectarMarca(simplificar(marca)));

module.exports = {
  extrairAtributos,
  marcaImprovisada,
  formatarMarca,
  retirarCorDoNome,
  formatarCor,
  TIPOS_COM_COR_LIVRE,
  CONSUMIVEIS,
};
