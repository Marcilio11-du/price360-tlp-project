/**
 * @file utils/categorias.js
 * @description Converte o tipo de artigo e a categoria da loja numa das nossas
 *              categorias. As categorias das lojas misturam marcas ("Samsung")
 *              e campanhas ("Natal", "Liquidação"), que aqui são ignoradas.
 */

const { extrairAtributos } = require('./productAttributes');

/** Usada quando nem o nome nem a categoria da loja dizem o que é o artigo. */
const CATEGORIA_POR_DEFEITO = 'Outros';

/** Categoria nossa → tipos de artigo (ver TIPOS em productAttributes). */
const TIPOS_POR_CATEGORIA = {
  'Telemóveis': ['telemovel'],
  'Tablets': ['tablet'],
  'Computadores': ['portatil', 'desktop'],
  'Televisores e Monitores': ['tv', 'monitor', 'monitor_interactivo', 'projector', 'caixa_tv'],
  'Áudio e Som': ['fones', 'coluna', 'barra_som', 'microfone'],
  'Smartwatches': ['smartwatch'],
  'Acessórios': ['pelicula', 'capa', 'cabo', 'carregador', 'adaptador', 'suporte', 'bolsa', 'powerbank', 'extensor', 'acessorio'],
  'Impressão': ['impressora', 'toner', 'tinteiro', 'fita'],
  'Informática': ['rato', 'teclado', 'webcam', 'memoria', 'cartao_memoria', 'pen', 'disco', 'grafica', 'processador', 'rede', 'telefone_fixo'],
  'Segurança': ['camara', 'gravador', 'videoporteiro', 'ponto'],
  'Electrodomésticos': ['frigorifico', 'arca', 'lavar_loica', 'lavar_roupa', 'lavar_secar', 'secar_roupa', 'fogao',
    'microondas', 'forno', 'ar_condicionado', 'ventoinha', 'aspirador', 'pequeno_electro'],
  'Energia': ['ups', 'powerstation', 'lampada', 'pilha'],
  'Gaming': ['consola'],
  'Escritório': ['papel', 'pos'],
  'Casa': ['movel'],
};

const CATEGORIA_POR_TIPO = Object.fromEntries(
  Object.entries(TIPOS_POR_CATEGORIA).flatMap(([categoria, tipos]) => tipos.map((t) => [t, categoria])),
);

/** Palavras da categoria da loja → categoria nossa. A ordem conta. */
const POR_CATEGORIA_DA_LOJA = [
  [/capas?|carregador|cabos|powerbank|acumulador|acessorios (?:de )?(?:telemovel|mobile|mobilidade)|suportes? (?:de|e) (?:tv|telemove|acessorios)|adaptadores/, 'Acessórios'],
  [/smartphone(?!s e tablets)|telemovel|telemoveis/, 'Telemóveis'],
  [/tablets?\/?$/, 'Tablets'],
  [/portateis(?! *\/)|desktops|computador/, 'Computadores'],
  [/smartwatch|relogios|^watch/, 'Smartwatches'],
  [/auscultador|fones|colunas?|soundbar|som\/|audio/, 'Áudio e Som'],
  [/cctv|camaras? (?:de seguranca|ip|analogica)|controlo de acesso|controle de acesso|seguranca|dvr|intrusao|porteiro|raios-x|torniquete|cancela/, 'Segurança'],
  [/impressao|impressora/, 'Impressão'],
  [/televisores|^tv$|\/tv|monitor/, 'Televisores e Monitores'],
  [/electrodomestico|eletrodomestico|frigorifico|geladeira|maquinas? de lavar|fogao|microondas|ar condicionado|climatizacao|encastre|aspirador|grelhador|bebedor|secadora|ferros|ventilacao/, 'Electrodomésticos'],
  [/jogos|consola|gaming/, 'Gaming'],
  [/energia|pilhas|lampada|extensao|ups/, 'Energia'],
  [/informatica|router|switch|armazenamento\/|redes/, 'Informática'],
  [/escritorio|papelaria|^pos$/, 'Escritório'],
  [/beleza|saude|perfume|cabelo|rosto|cuidados|barbear|higiene/, 'Beleza e Saúde'],
  [/supermercado|mercearia|bebidas|alimentar|alimentacao|lacticinio|cereais/, 'Supermercado'],
  [/casa|decoracao|cozinha|moveis|organizador|jardim|cantil|limpeza|armazenamento de alimentos/, 'Casa'],
];

/** Termos inequívocos de mercearia, que não têm tipo próprio no extractor. */
const RE_SUPERMERCADO = /^(?:arroz|feijao|leite|acucar|oleo (?:de|alimentar|vegetal|palma)|agua mineral|coca-?cola|massa|esparguete|farinha|sal |cafe |cha |sumo|vinho|cerveja|refrigerante|bolachas?)/;

const simplificar = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Todas as categorias que o scraping pode atribuir. */
const CATEGORIAS = [...new Set([
  ...Object.keys(TIPOS_POR_CATEGORIA),
  ...POR_CATEGORIA_DA_LOJA.map(([, c]) => c),
  CATEGORIA_POR_DEFEITO,
])];

/**
 * @param {{ name: string, marca?: string, referencia?: string, categoria?: string }} oferta
 * @param {object} [atributos] atributos já extraídos do artigo
 * @returns {string} uma das CATEGORIAS
 */
function mapearCategoria(oferta, atributos = extrairAtributos({ ...oferta, nome: oferta.name })) {
  const porTipo = CATEGORIA_POR_TIPO[atributos.tipo];
  if (porTipo) return porTipo;
  if (RE_SUPERMERCADO.test(simplificar(oferta.name))) return 'Supermercado';

  const daLoja = simplificar(oferta.categoria).trim();
  // Do mais específico (fim do caminho) para o mais geral.
  const partes = daLoja.split('/').map((p) => p.trim()).filter(Boolean).reverse();
  for (const parte of [...partes, daLoja]) {
    const regra = POR_CATEGORIA_DA_LOJA.find(([re]) => re.test(parte));
    if (regra) return regra[1];
  }
  return CATEGORIA_POR_DEFEITO;
}

module.exports = { mapearCategoria, CATEGORIAS, CATEGORIA_POR_DEFEITO };
