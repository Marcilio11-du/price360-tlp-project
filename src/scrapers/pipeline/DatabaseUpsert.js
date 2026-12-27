/**
 * @file DatabaseUpsert.js
 * @description Lógica de UPSERT para a tabela Produto_Loja.
 *
 * Fluxo de um lote:
 *   1. Resolver o Produto de cada oferta: primeiro pela página já conhecida da
 *      loja, depois pelo matching entre lojas (utils/productMatching). Só cria
 *      um produto quando não há nenhum igual.
 *   2. Agrupar as ofertas por produto. Uma loja tem no máximo uma oferta por
 *      produto (UNIQUE id_produto,id_loja): entre várias cores fica a mais
 *      barata em stock.
 *   3. Gravar. Esgotado = quantidade 0. Uma oferta apagada com soft delete é
 *      reactivada, porque a linha antiga continua a ocupar a chave única.
 */

const db = require('../../config/db');
const { IndiceProdutos, encontrarConflito } = require('../../utils/productMatching');
const { extrairAtributos, marcaImprovisada, formatarMarca, retirarCorDoNome, formatarCor } = require('../../utils/productAttributes');
const { mapearCategoria, CATEGORIAS } = require('../../utils/categorias');
const { normalizarMoeda } = require('../../utils/moeda');
const { limparTexto } = require('../../utils/texto');
const { getScraperConfig } = require('../base/ScraperConfig');

const DESCRICAO_AUTOMATICA = 'Categoria criada automaticamente pelo scraper';

/** Janela em que uma oferta mais barata, vista noutro lote, ainda é válida. */
const HORAS_OFERTA_RECENTE = 12;

/** Acima desta parte de ofertas em falta, suspeita-se do scraper e não da loja. */
const MAX_PARTE_DESAPARECIDA = 0.4;

// Cache em memória para evitar queries repetidas na mesma execução
const _cache = {
  categorias: {},   // nome → id
  lojas: {},        // codigo → id
  catalogo: null,   // Promise<{ indice, porLink, antigos }>
};

/** Fila que serializa procurar+criar: duas lojas em paralelo não criam o mesmo produto. */
let _fila = Promise.resolve();

const cortar = (texto, maximo) => (texto ? String(texto).slice(0, maximo) : null);

class DatabaseUpsert {

  // ─── Helpers de resolução ─────────────────────────────────────────────────

  /**
   * Obtém (ou cria) uma categoria pelo nome.
   * @param {string} nome
   * @returns {Promise<number>} id da categoria
   */
  static async resolveCategoria(nome = 'Outros') {
    if (_cache.categorias[nome]) return _cache.categorias[nome];

    const [rows] = await db.query(
      'SELECT id FROM Categoria WHERE nome = ? LIMIT 1', [nome]
    );

    if (rows.length > 0) {
      _cache.categorias[nome] = rows[0].id;
      return rows[0].id;
    }

    // Criar categoria se não existir
    const [result] = await db.query(
      'INSERT INTO Categoria (nome, description) VALUES (?, ?)',
      [nome, DESCRICAO_AUTOMATICA]
    );
    _cache.categorias[nome] = result.insertId;
    return result.insertId;
  }

  /**
   * Obtém id da loja pelo código.
   * @param {string} codigo  ex: 'ncr'
   * @returns {Promise<number>}
   */
  static async resolveLoja(codigo) {
    if (_cache.lojas[codigo]) return _cache.lojas[codigo];

    const [rows] = await db.query(
      'SELECT id FROM Loja WHERE codigo = ? LIMIT 1', [codigo]
    );

    if (rows.length === 0) {
      // Auto-criar a loja se o setup SQL ainda não a tiver registado —
      // evita perder TODOS os produtos de uma loja por falta de linha na Loja.
      try {
        const nomeLoja = getScraperConfig(codigo)?.nome || codigo.charAt(0).toUpperCase() + codigo.slice(1);
        // Sem email: não se inventa um contacto que a loja não publicou.
        const [ins] = await db.query(
          "INSERT INTO Loja (codigo, nome, municipio, endereco) VALUES (?, ?, 'Luanda', 'Luanda, Angola')",
          [codigo, nomeLoja]
        );
        _cache.lojas[codigo] = ins.insertId;
        console.warn(`[DatabaseUpsert] Loja "${codigo}" não existia e foi criada automaticamente (id ${ins.insertId}).`);
        return ins.insertId;
      } catch (err) {
        throw new Error(`Loja com código "${codigo}" não encontrada e falha ao criar: ${err.message}`);
      }
    }

    _cache.lojas[codigo] = rows[0].id;
    return rows[0].id;
  }

  /** Carrega uma vez por execução os produtos activos e as ofertas conhecidas. */
  static carregarCatalogo() {
    _cache.catalogo ||= (async () => {
      const indice = new IndiceProdutos();
      const porLink = new Map();
      const antigos = new Map();

      const [produtos] = await db.query(
        `SELECT p.id, p.nome, p.marca, c.nome AS categoria, c.description AS categoria_descricao
           FROM Produto p LEFT JOIN Categoria c ON c.id = p.id_categoria
          WHERE p.deleted_at IS NULL ORDER BY p.id`
      );
      const marcas = new Map();
      for (const p of produtos) {
        const improvisada = marcaImprovisada(p.nome, p.marca);
        const marca = improvisada ? null : p.marca;
        marcas.set(p.id, marca);
        indice.adicionar(p.id, { nome: p.nome, marca });
        const categoriaDaLoja = p.categoria_descricao === DESCRICAO_AUTOMATICA && !CATEGORIAS.includes(p.categoria);
        if (improvisada || categoriaDaLoja) antigos.set(p.id, { nome: p.nome, improvisada, categoriaDaLoja });
      }

      const [ofertas] = await db.query(
        'SELECT id_produto, id_loja, link, nome_origem, referencia FROM Produto_Loja'
      );
      for (const o of ofertas) {
        if (!marcas.has(o.id_produto)) continue;
        if (o.link) porLink.set(`${o.id_loja}|${o.link}`, o.id_produto);
        if (o.nome_origem) {
          indice.adicionar(o.id_produto, { nome: o.nome_origem, marca: marcas.get(o.id_produto), referencia: o.referencia });
        }
      }
      return { indice, porLink, antigos };
    })().catch((erro) => { _cache.catalogo = null; throw erro; });
    return _cache.catalogo;
  }

  /**
   * Obtém (ou cria) o produto de uma oferta.
   * @param {object} oferta  Oferta segundo o contrato de BaseScraper
   * @param {number} idLoja
   * @param {{ criar?: boolean }} opcoes
   * @returns {Promise<number|null>} id do produto; null se não existe e criar=false
   */
  static resolveProduto(oferta, idLoja, { criar = true } = {}) {
    const tarefa = _fila.then(() => this._resolveProduto(oferta, idLoja, criar));
    _fila = tarefa.catch(() => {});
    return tarefa;
  }

  static async _resolveProduto(oferta, idLoja, criar) {
    const { indice, porLink, antigos } = await this.carregarCatalogo();
    const atributos = extrairAtributos({ nome: oferta.name, marca: oferta.marca, referencia: oferta.referencia });
    const chaveLink = oferta.url ? `${idLoja}|${cortar(oferta.url, 500)}` : null;

    // 1. A mesma página da mesma loja continua no mesmo produto, a não ser que
    //    a loja a tenha reaproveitado para outro artigo.
    let id = chaveLink ? porLink.get(chaveLink) ?? null : null;
    if (id && indice.produtos.get(id).descricoes.some((d) => encontrarConflito(atributos, d))) id = null;

    // 2. O mesmo artigo já existe, vindo desta ou de outra loja.
    id ??= indice.procurar(atributos);

    if (!id && !criar) return null;
    if (!id) {
      const nome = retirarCorDoNome(limparTexto(oferta.name), atributos.tipo);
      const idCategoria = await this.resolveCategoria(mapearCategoria(oferta, atributos));
      // Marca vazia quando não se sabe: não se inventa a partir do nome.
      const marca = cortar(formatarMarca(atributos.marca), 120) || '';
      const [result] = await db.query(
        `INSERT INTO Produto (nome, marca, descricao, id_categoria)
         VALUES (?, ?, ?, ?)`,
        [cortar(nome, 150), marca, nome, idCategoria]
      );
      id = result.insertId;
    } else if (antigos.has(id)) {
      await this.corrigirProdutoAntigo(id, antigos.get(id), oferta, atributos);
      antigos.delete(id);
    }

    indice.adicionar(id, atributos);
    if (chaveLink) porLink.set(chaveLink, id);
    return id;
  }

  /** Substitui a marca improvisada e a categoria da loja ("Samsung", "Natal"). */
  static async corrigirProdutoAntigo(id, antigo, oferta, atributos) {
    if (antigo.improvisada) {
      await db.query('UPDATE Produto SET marca = ? WHERE id = ?', [cortar(formatarMarca(atributos.marca), 120) || '', id]);
    }
    if (antigo.categoriaDaLoja) {
      const idCategoria = await this.resolveCategoria(mapearCategoria(oferta, atributos));
      await db.query('UPDATE Produto SET id_categoria = ? WHERE id = ?', [idCategoria, id]);
    }
  }

  // ─── Upsert principal ────────────────────────────────────────────────────

  /** Preço, quantidade e moeda prontos a gravar, ou o motivo para ignorar. */
  static prepararOferta(oferta) {
    const { name, storeCode } = oferta;
    if (!name || !storeCode) throw new Error('Campos obrigatórios em falta: name, storeCode');

    const moeda = normalizarMoeda(oferta.currency);
    if (!moeda) return { motivo: `Moeda não suportada (${oferta.currency}) para produto "${name}"` };

    const preco = typeof oferta.price === 'number'
      ? oferta.price
      : parseFloat(String(oferta.price ?? '').replace(/\s/g, '').replace(/\./g, '').replace(',', '.')) || 0;

    // Sem indicação de stock assume-se 1; 0 é um valor real e tem de ser respeitado.
    const qty = Math.floor(Number(oferta.quantidade ?? oferta.stock ?? 1));
    const quantidade = preco > 0 && Number.isFinite(qty) && qty > 0 ? qty : 0;
    return { oferta, preco: preco > 0 ? preco : null, quantidade, moeda, link: cortar(oferta.url, 500) };
  }

  /** Em stock primeiro, depois com preço, depois o mais barato. */
  static compararOfertas(a, b) {
    return (b.quantidade > 0) - (a.quantidade > 0)
      || (b.preco !== null) - (a.preco !== null)
      || a.preco - b.preco;
  }

  /**
   * Insere ou actualiza a oferta de uma loja para um produto.
   * @param {Set<string>} linksVistos  Páginas deste produto vistas neste lote
   */
  static async gravarOferta(idProduto, idLoja, { oferta, preco, quantidade, moeda, link }, linksVistos) {
    const cor = cortar(formatarCor(limparTexto(oferta.cor)) || extrairAtributos(oferta.name).cor, 60);
    const nomeOrigem = cortar(limparTexto(oferta.name), 255);
    const referencia = cortar(limparTexto(oferta.referencia), 120);
    const imagem = cortar(oferta.image, 500);

    // Inclui linhas com soft delete: ocupam a mesma chave única.
    const [[actual]] = await db.query(
      `SELECT id, preco, quantidade, link, deleted_at,
              data_atualizacao >= DATE_SUB(NOW(), INTERVAL ? HOUR) AS recente
         FROM Produto_Loja WHERE id_produto = ? AND id_loja = ? LIMIT 1`,
      [HORAS_OFERTA_RECENTE, idProduto, idLoja]
    );
    const resultado = (action, id) => ({
      action,
      success: action !== 'skip',
      data: { id_produto_loja: id, id_produto: idProduto, id_loja: idLoja },
      produto: { id: idProduto, nome: oferta.name },
      preco: preco ?? Number(actual?.preco),
      quantidade,
      moeda,
      timestamp: new Date().toISOString(),
    });

    // O produto existe noutra loja, mas desta não há oferta nem preço para gravar.
    if (!actual && preco === null) return { ...resultado('skip', null), preco: null, error: 'Sem preço' };

    if (!actual) {
      const [ins] = await db.query(
        `INSERT INTO Produto_Loja
          (id_produto, id_loja, preco, quantidade, link, imagem, moeda, nome_origem, referencia, cor, data_atualizacao)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [idProduto, idLoja, preco, quantidade, link, imagem, moeda, nomeOrigem, referencia, cor]
      );
      await db.query('INSERT INTO Historico_Preco (id_produto_loja, preco) VALUES (?, ?)', [ins.insertId, preco]);
      return resultado('insert', ins.insertId);
    }

    // A oferta gravada é outra cor que não apareceu neste lote: só a trocamos
    // se esta for melhor, ou se a gravada já for antiga.
    const outraCorEmStock = !actual.deleted_at && actual.quantidade > 0
      && actual.link && link && actual.link !== link && !linksVistos.has(actual.link);
    if (outraCorEmStock && (quantidade === 0 || (actual.recente && Number(actual.preco) <= preco))) {
      return resultado('skip', actual.id);
    }

    if (preco === null) {
      // A loja conhece o artigo mas não mostra preço: fica o último, sem stock.
      await db.query('UPDATE Produto_Loja SET quantidade = 0, data_atualizacao = NOW() WHERE id = ?', [actual.id]);
      return resultado('update', actual.id);
    }

    if (Number(actual.preco) !== preco) {
      await db.query('INSERT INTO Historico_Preco (id_produto_loja, preco) VALUES (?, ?)', [actual.id, preco]);
    }
    await db.query(
      `UPDATE Produto_Loja
         SET preco = ?, quantidade = ?, link = ?, imagem = ?, moeda = ?, nome_origem = ?, referencia = ?, cor = ?,
             data_atualizacao = NOW(),
             restored_at = IF(deleted_at IS NULL, restored_at, NOW()), deleted_at = NULL
       WHERE id = ?`,
      [preco, quantidade, link, imagem, moeda, nomeOrigem, referencia, cor, actual.id]
    );
    return resultado('update', actual.id);
  }

  /**
   * Insere ou actualiza uma única oferta.
   * @param {object} produtoLoja  Oferta segundo o contrato de BaseScraper
   * @returns {Promise<object>} { action, success, ... }
   */
  static async upsertProdutoLoja(produtoLoja) {
    const { results } = await this.upsertBatch([produtoLoja]);
    return results[0];
  }

  /**
   * Upsert em batch. Passa todas as ofertas de uma loja no mesmo lote sempre que
   * possível: é aqui que se escolhe a cor mais barata em stock.
   * @param {Array} produtos
   * @returns {Promise<object>} stats
   */
  static async upsertBatch(produtos) {
    const stats = {
      total: produtos.length,
      inserts: 0,
      updates: 0,
      skips: 0,
      errors: 0,
      variantes: 0,   // cores não gravadas por haver outra mais barata em stock
      esgotados: 0,   // ofertas gravadas com quantidade 0
      results: [],
      startTime: new Date(),
      endTime: null,
      duration: 0,
    };
    const contagem = { insert: 'inserts', update: 'updates', skip: 'skips', variante: 'variantes' };
    const registar = (resultado) => {
      stats.results.push(resultado);
      stats[contagem[resultado.action] || 'errors']++;
    };
    const semSucesso = (action, produto, error) => registar({
      action, success: false, error, produto: produto?.name, timestamp: new Date().toISOString(),
    });

    const grupos = new Map();
    for (const produto of produtos) {
      try {
        const pronta = this.prepararOferta(produto);
        if (pronta.motivo) { semSucesso('skip', produto, pronta.motivo); continue; }

        const idLoja = await this.resolveLoja(produto.storeCode);
        // Sem preço nunca se cria um produto: só serve para o que já existe.
        const idProduto = await this.resolveProduto(produto, idLoja, { criar: pronta.preco !== null });
        if (!idProduto) { semSucesso('skip', produto, `Sem preço e ainda desconhecido: "${produto.name}"`); continue; }

        const chave = `${idProduto}|${idLoja}`;
        if (!grupos.has(chave)) grupos.set(chave, { idProduto, idLoja, ofertas: [] });
        grupos.get(chave).ofertas.push(pronta);
      } catch (error) {
        semSucesso('error', produto, error.message);
      }
    }

    for (const { idProduto, idLoja, ofertas } of grupos.values()) {
      const [melhor, ...outras] = ofertas.sort(this.compararOfertas);
      try {
        const linksVistos = new Set(ofertas.map((o) => o.link).filter(Boolean));
        registar(await this.gravarOferta(idProduto, idLoja, melhor, linksVistos));
        if (stats.results.at(-1).success && melhor.quantidade === 0) stats.esgotados++;
        for (const { oferta } of outras) {
          registar({ action: 'variante', success: true, produto: { id: idProduto, nome: oferta.name }, timestamp: new Date().toISOString() });
        }
      } catch (error) {
        semSucesso('error', melhor.oferta, error.message);
      }
    }

    stats.endTime = new Date();
    stats.duration = stats.endTime - stats.startTime;
    return stats;
  }

  /**
   * Marca como esgotadas as ofertas que a loja deixou de listar. Só pode ser
   * chamada depois de percorrer o catálogo inteiro: há lojas (iTec) que escondem
   * os esgotados em vez de os assinalar. Se faltarem demasiadas, não faz nada.
   * @param {string} codigo  Código da loja
   * @param {Set<string>} linksVistos  Páginas de produto vistas nesta execução
   * @returns {Promise<number>} ofertas marcadas
   */
  static async esgotarDesaparecidas(codigo, linksVistos) {
    const idLoja = await this.resolveLoja(codigo);
    const vistos = new Set([...linksVistos].map((l) => cortar(l, 500)));
    const [emStock] = await db.query(
      'SELECT id, link FROM Produto_Loja WHERE id_loja = ? AND deleted_at IS NULL AND quantidade > 0 AND link IS NOT NULL', [idLoja]
    );
    const ids = emStock.filter((o) => !vistos.has(o.link)).map((o) => o.id);
    if (ids.length === 0) return 0;
    if (ids.length > emStock.length * MAX_PARTE_DESAPARECIDA) {
      console.warn(`[DatabaseUpsert] ${codigo}: ${ids.length} de ${emStock.length} ofertas não apareceram; parece erro de leitura e nada foi alterado.`);
      return 0;
    }
    await db.query('UPDATE Produto_Loja SET quantidade = 0, data_atualizacao = NOW() WHERE id IN (?)', [ids]);
    return ids.length;
  }

  /**
   * Esconde (soft delete) ofertas que não são vistas há mais de X dias.
   * O histórico de preços fica; o upsert reactiva a oferta se ela reaparecer.
   * @param {number} diasAntigos
   */
  static async cleanOldData(diasAntigos = 30) {
    try {
      const [result] = await db.query(
        `UPDATE Produto_Loja
            SET deleted_at = NOW()
          WHERE deleted_at IS NULL
            AND data_atualizacao IS NOT NULL
            AND data_atualizacao < DATE_SUB(NOW(), INTERVAL ? DAY)`,
        [diasAntigos]
      );
      return { success: true, affectedRows: result.affectedRows, diasAntigos, timestamp: new Date().toISOString() };
    } catch (error) {
      return { success: false, error: error.message, timestamp: new Date().toISOString() };
    }
  }

  /**
   * Estatísticas da tabela.
   */
  static async getStats() {
    try {
      const [stats] = await db.query(`
        SELECT
          COUNT(DISTINCT id_produto) AS total_produtos,
          COUNT(DISTINCT id_loja)    AS total_lojas,
          COUNT(*)                   AS total_registros,
          MIN(data_atualizacao)      AS primeira_atualizacao,
          MAX(data_atualizacao)      AS ultima_atualizacao,
          AVG(preco)                 AS preco_medio,
          MIN(preco)                 AS preco_minimo,
          MAX(preco)                 AS preco_maximo
        FROM Produto_Loja
        WHERE deleted_at IS NULL
      `);
      return { success: true, data: stats[0] || {}, timestamp: new Date().toISOString() };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  /** Limpa cache em memória. O pipeline chama-a no início de cada execução. */
  static clearCache() {
    _cache.categorias = {};
    _cache.lojas = {};
    _cache.catalogo = null;
  }
}

module.exports = DatabaseUpsert;
