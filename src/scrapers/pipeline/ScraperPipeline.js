/**
 * @file ScraperPipeline.js
 * @description Orquestra a execução de scrapers e atualização de dados.
 * Executa scrapers em paralelo, faz upsert em BD, e registra logs.
 */

const { getActiveScrapers, instantiateScraper } = require('../base/ScraperConfig');
const { motorDaLoja, emSombra, temposDeEspera } = require('../base/MotorConfig');
const DatabaseUpsert = require('./DatabaseUpsert');
const ExecucaoScraping = require('./ExecucaoScraping');
const ImportadorOfertas = require('./ImportadorOfertas');
const logger = require('./Logger');
const { LojaBloqueadaError } = require('../base/erros');

/** Falhas seguidas a partir das quais se desiste da loja nesta execução. */
const MAX_FALHAS_SEGUIDAS = 3;
/** Pausa entre pesquisas à mesma loja. */
const PAUSA_ENTRE_TERMOS_MS = 1000;

/** Estatísticas vazias: o painel lê estes campos mesmo quando a loja falha. */
const semUpserts = () => ({
  total: 0, inserts: 0, updates: 0, skips: 0, errors: 0, variantes: 0, esgotados: 0, results: [], duration: 0,
});

class ScraperPipeline {
  constructor(options = {}) {
    this.parallelLimit = options.parallelLimit || 5; // Lojas em simultâneo (cada uma tem o seu próprio ritmo)
    this.batchSize = options.batchSize || 50;
    this.maxProductsPerScraper = options.maxProductsPerScraper || 1000;
    this.pausaEntreTermos = options.pausaEntreTermos ?? PAUSA_ENTRE_TERMOS_MS;
    // Substituíveis nos testes
    this.obterLojas = options.obterLojas || getActiveScrapers;
    this.criarScraper = options.criarScraper || instantiateScraper;
    this.temposMotorGo = options.temposMotorGo; // por defeito, os das variáveis de ambiente
  }

  /**
   * Executa o pipeline completo de scrapers.
   * @param {Array<string>} termosBusca - Termos para buscar (ex: ['Laptop', 'iPhone', 'iPad']).
   *   As lojas em modo catálogo ignoram-nos e percorrem as suas secções.
   * @returns {Promise<object>} Estatísticas gerais. Em `scrapers[codigo].estado`:
   *   `concluida` (a loja respondeu), `bloqueada` (401/403/challenge) ou `falhou`.
   */
  async execute(termosBusca = []) {
    const startTime = new Date();
    const stats = {
      startTime,
      endTime: null,
      totalDuration: 0,
      processed: 0,
      failed: 0,
      totalInserts: 0,
      totalUpdates: 0,
      totalErrors: 0,
      scrapers: {}
    };

    try {
      logger.info('[START] Iniciando pipeline de scrapers', {
        termos_busca: termosBusca,
        lojas_ativas: this.obterLojas().length
      });

      const activeScrapers = this.obterLojas();
      // Produtos podem ter sido criados, juntos ou apagados desde a última vez.
      DatabaseUpsert.clearCache();
      // Recolhas do motor Go que ficaram por importar, ex.: a API reiniciou a meio.
      try {
        await ImportadorOfertas.importarPendentes();
      } catch (error) {
        logger.error('Falha ao importar recolhas anteriores do motor Go', { erro: error.message });
      }

      if (activeScrapers.length === 0) {
        logger.warn('Nenhum scraper ativo disponível');
        return stats;
      }

      // Se não tiver termos, usar termos padrão
      if (termosBusca.length === 0) {
        termosBusca = this.getDefaultSearchTerms();
      }

      // Executar scrapers em paralelo com limite
      const resultados = await this.executeScrapersParallel(activeScrapers, termosBusca);

      // Processar resultados
      for (const config of activeScrapers) {
        const resultado = resultados[config.codigo]
          || { success: false, estado: 'falhou', scraper: config.codigo, error: 'Erro desconhecido', produtosColetados: 0, upsertStats: semUpserts() };
        stats.scrapers[config.codigo] = resultado;

        // Uma loja bloqueada a meio pode já ter ofertas gravadas.
        const { upsertStats } = resultado;
        stats.totalInserts += upsertStats.inserts;
        stats.totalUpdates += upsertStats.updates;
        stats.totalErrors += upsertStats.errors;

        if (resultado.success) {
          stats.processed++;
          logger.logScraperSuccess(config.nome, upsertStats);
        } else {
          stats.failed++;
          logger.logScraperError(config.nome, new Error(resultado.error), { estado: resultado.estado });
        }
      }

      // Estatísticas finais
      stats.endTime = new Date();
      stats.totalDuration = stats.endTime - startTime;

      logger.logPipelineComplete(stats);

      return stats;
    } catch (error) {
      logger.error('Erro crítico no pipeline', { erro: error.message });
      throw error;
    }
  }

  /**
   * Executa múltiplos scrapers em paralelo com limite de concorrência.
   * @param {Array} activeScrapers - Scrapers activos
   * @param {Array} termosBusca - Termos para buscar
   * @returns {Promise<object>} Resultados por código de scraper
   */
  async executeScrapersParallel(activeScrapers, termosBusca) {
    const resultados = {};
    const fila = [...activeScrapers];

    // Cada vaga livre pega logo na loja seguinte: uma loja lenta não atrasa as outras.
    const trabalhar = async () => {
      for (let config = fila.shift(); config; config = fila.shift()) {
        try {
          resultados[config.codigo] = { ...await this.executeSingleScraper(config, termosBusca), codigo: config.codigo };
        } catch (error) {
          console.error('Erro em execução de scraper:', error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.parallelLimit, fila.length) }, trabalhar));

    return resultados;
  }

  /** Uma pesquisa como lote único, para seguir o mesmo caminho do catálogo. */
  async *pesquisar(scraper, termo) {
    yield (await scraper.searchProduct(termo)).slice(0, this.maxProductsPerScraper);
  }

  /**
   * Executa um scraper individual com todos os termos de busca, ou com as
   * secções do próprio scraper se ele recolher por catálogo.
   * Nunca lança: a falha de uma loja não pode afectar as outras. As ofertas que
   * não foram vistas ficam na BD exactamente como estavam.
   * @param {object} config - Config do scraper
   * @param {Array} termosBusca - Termos para buscar
   * @returns {Promise<object>} Resultado da execução
   */
  async executeSingleScraper(config, termosBusca) {
    if (motorDaLoja(config.codigo) === 'go') return this.executarNoMotorGo(config);

    const inicio = Date.now();
    const resultado = {
      success: false,
      estado: 'falhou',
      scraper: config.codigo,
      produtosColetados: 0,
      errosExtracao: 0,
      termosFalhados: [],
      upsertStats: semUpserts(),
    };

    try {
      const scraper = this.criarScraper(config.codigo);
      if (!scraper) {
        throw new Error(`Não foi possível instanciar scraper para ${config.codigo}`);
      }

      // No modo catálogo as secções do scraper fazem o papel dos termos.
      const porCatalogo = scraper.modo === 'catalogo';
      const passos = porCatalogo
        ? scraper.seccoes.map((s) => ({ nome: s.nome, lotes: () => scraper.recolherSeccao(s) }))
        : termosBusca.map((t) => ({ nome: t, lotes: () => this.pesquisar(scraper, t) }));

      logger.info(`Iniciando ${config.nome}`, { modo: porCatalogo ? 'catalogo' : 'pesquisa', passos: passos.length });

      const unicos = new Map();
      const termosSemResultados = [];
      let falhasSeguidas = 0;
      let termosComResposta = 0;
      let interrompida = null;

      // Percorrer cada termo ou secção
      for (const [i, { nome, lotes }] of passos.entries()) {
        if (i > 0) await this.delay(this.pausaEntreTermos);
        let recebidos = 0;
        try {
          for await (const lote of lotes()) {
            recebidos += lote.length;
            // Deduplicar: o mesmo artigo sai em vários termos
            for (const p of lote) {
              const chave = p.url || p.idExterno || (p.name || '').toLowerCase();
              if (!unicos.has(chave)) unicos.set(chave, p);
            }
          }
          termosComResposta++;
          falhasSeguidas = 0;
          if (recebidos === 0) termosSemResultados.push(nome);
        } catch (error) {
          resultado.errosExtracao++;
          resultado.termosFalhados.push(nome);
          resultado.error = error.message;
          logger.warn(`Erro ao recolher "${nome}" em ${config.nome}`, { erro: error.message, recebidos });

          if (error instanceof LojaBloqueadaError) {
            interrompida = 'bloqueada';
            break;
          }
          if (++falhasSeguidas >= MAX_FALHAS_SEGUIDAS) {
            interrompida = 'falhou';
            break;
          }
        }
      }

      // Um termo isolado que falha não invalida a loja; fica em termosFalhados.
      resultado.estado = interrompida || (termosComResposta > 0 ? 'concluida' : 'falhou');
      resultado.success = resultado.estado === 'concluida';
      const finais = [...unicos.values()];
      resultado.produtosColetados = finais.length;

      logger.info(`${config.nome}: extração ${resultado.estado}`, {
        termos_com_resposta: termosComResposta,
        termos_vazios: termosSemResultados,
        termos_falhados: resultado.termosFalhados,
        produtos_unicos: finais.length,
      });

      // O que foi recolhido antes de uma falha é real e pode ser gravado.
      if (finais.length > 0) resultado.upsertStats = await DatabaseUpsert.upsertBatch(finais);

      const catalogoInteiro = porCatalogo && resultado.success && !scraper.catalogoIncompleto
        && resultado.termosFalhados.length === 0;
      if (catalogoInteiro) {
        resultado.desaparecidas = await DatabaseUpsert.esgotarDesaparecidas(
          config.codigo, new Set(finais.map((p) => p.url).filter(Boolean)),
        );
      }
      if (emSombra(config.codigo)) {
        await this.prepararComparacao(config.codigo, finais, {
          estado: resultado.estado, completo: catalogoInteiro, duracaoMs: Date.now() - inicio, erro: resultado.error,
        });
      }
      return resultado;
    } catch (error) {
      return { ...resultado, success: false, estado: 'falhou', error: error.message };
    }
  }

  /**
   * Loja recolhida pelo motor Go: cria o pedido, espera pelo fim e importa o
   * resultado. Nunca lança nem fica pendurada (ver ExecucaoScraping.esperar).
   * @returns {Promise<object>} O mesmo formato de executeSingleScraper
   */
  async executarNoMotorGo(config) {
    const resultado = {
      success: false,
      estado: 'falhou',
      motor: 'go',
      scraper: config.codigo,
      produtosColetados: 0,
      errosExtracao: 0,
      termosFalhados: [],
      upsertStats: semUpserts(),
    };
    try {
      resultado.idExecucao = await ExecucaoScraping.pedir(config.codigo);
      logger.info(`${config.nome}: recolha pedida ao motor Go`, { execucao: resultado.idExecucao });
      const execucao = await ExecucaoScraping.esperar(resultado.idExecucao, this.temposMotorGo || temposDeEspera());
      if (execucao.erro) resultado.error = execucao.erro;

      const importacao = await ImportadorOfertas.importar(execucao.id);
      if (!importacao.importada) throw new Error(`Recolha ${execucao.id} não importada: ${importacao.motivo}`);
      const { produtosColetados, desaparecidas, upsertStats } = importacao;
      Object.assign(resultado, { produtosColetados, upsertStats, estado: execucao.estado, success: execucao.estado === 'concluida' });
      if (desaparecidas !== undefined) resultado.desaparecidas = desaparecidas;
      return resultado;
    } catch (error) {
      return { ...resultado, success: false, estado: 'falhou', error: error.message };
    }
  }

  /**
   * Loja em sombra: guarda a recolha do Node e pede a mesma ao Go, para comparar.
   * O pedido só é feito agora para a loja não receber pedidos dos dois motores
   * ao mesmo tempo. Uma falha aqui não afecta a recolha já gravada.
   */
  async prepararComparacao(codigo, ofertas, execucao) {
    try {
      await ExecucaoScraping.registarNode(codigo, ofertas, execucao);
      // Uma loja que nos recusou não leva mais pedidos.
      if (execucao.estado !== 'bloqueada') await ExecucaoScraping.pedir(codigo, { sombra: true });
    } catch (error) {
      logger.warn(`${codigo}: não foi possível preparar a comparação de motores`, { erro: error.message });
    }
  }

  /**
   * Termos de busca padrão para produtos de tecnologia.
   * @returns {Array} Termos
   */
  getDefaultSearchTerms() {
    return [
      'Laptop',
      'Portátil',
      'iPhone',
      'Samsung Galaxy',
      'Galaxy',
      'Smart TV',
      'iPad',
      'Tablet',
      'Monitor',
      'Teclado',
      'Mouse',
      'Headset',
      'SSD',
      'RAM',
      'Processador',
      'Placa de Vídeo',
      'Webcam',
      'Smartwatch',
      'Carregador',
      'Cabo USB',
      'Arroz',
      'Feijão',
      'Óleo de Palma',
      'Banana',
      'Leite',
      'Coca-Cola',
      'Água Mineral',
      'Açúcar'
    ];
  }

  /**
   * Utilitário para delay.
   * @param {number} ms - Milissegundos
   * @returns {Promise<void>}
   */
  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Esconde (soft delete) ofertas antigas.
   * @param {number} diasAntigos - Esconder ofertas não vistas há mais de X dias
   * @returns {Promise<object>} Resultado da limpeza
   */
  async cleanOldData(diasAntigos = 30) {
    logger.info('Iniciando limpeza de dados antigos', { dias: diasAntigos });
    const result = await DatabaseUpsert.cleanOldData(diasAntigos);
    
    if (result.success) {
      logger.info('Limpeza concluída', { 
        registros_escondidos: result.affectedRows,
        dias_retidos: diasAntigos
      });
    } else {
      logger.error('Erro na limpeza', { erro: result.error });
    }

    return result;
  }

  /**
   * Obtém estatísticas do banco de dados.
   * @returns {Promise<object>} Estatísticas
   */
  async getStats() {
    return DatabaseUpsert.getStats();
  }
}

module.exports = ScraperPipeline;
