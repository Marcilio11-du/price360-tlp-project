/**
 * @module initDatabase
 * @description Inicializa o schema da base de dados de forma idempotente.
 * Cria as tabelas se não existirem (CREATE TABLE IF NOT EXISTS), adiciona
 * colunas em falta e regista constraints (UNIQUE e FK) de forma segura,
 * ignorando erros de duplicado quando o schema já se encontra atualizado.
 * Toda a inicialização é executada dentro de uma transação para garantir
 * consistência — em caso de erro, é feito rollback completo.
 */

const db = require("./db");

/**
 * Adiciona uma coluna a uma tabela de forma idempotente.
 * Se a coluna já existir, o MySQL devolve o código `ER_DUP_FIELDNAME`;
 * esse erro é silenciado para tornar a operação segura em execuções repetidas.
 * Qualquer outro erro de BD é propagado normalmente.
 * @param {import('mysql2/promise').PoolConnection} connection - Ligação ativa com transação.
 * @param {string} tableName         - Nome da tabela a alterar.
 * @param {string} columnDefinition  - Definição da coluna (ex.: "deleted_at DATETIME NULL").
 */
const ensureColumnExists = async (connection, tableName, columnDefinition) => {
  try {
    await connection.query(
      `ALTER TABLE ${tableName} ADD COLUMN ${columnDefinition}`,
    );
  } catch (error) {
    // ER_DUP_FIELDNAME: coluna já existe — ignora para tornar idempotente
    if (error.code !== "ER_DUP_FIELDNAME") {
      throw error;
    }
  }
};

/** Índices UNIQUE que cobrem exactamente estas colunas, por qualquer ordem. */
const findUniqueIndexes = async (connection, tableName, columns) => {
  const [rows] = await connection.query(
    `SELECT INDEX_NAME AS nome, COLUMN_NAME AS coluna, SUB_PART AS prefixo
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND NON_UNIQUE = 0`,
    [tableName],
  );
  const indices = new Map();
  for (const { nome, coluna, prefixo } of rows) {
    if (!indices.has(nome)) indices.set(nome, []);
    // Um índice só sobre parte do texto não garante a mesma unicidade
    indices.get(nome).push(prefixo ? `${coluna}(${prefixo})` : String(coluna).toLowerCase());
  }
  const pretendidas = columns.map((c) => c.toLowerCase()).sort().join(",");
  return [...indices]
    .filter(([, colunas]) => [...colunas].sort().join(",") === pretendidas)
    .map(([nome]) => nome);
};

/**
 * Garante uma constraint UNIQUE sobre uma ou mais colunas.
 * Sem nome explícito, o MySQL aceita criar o mesmo índice outra vez ("codigo_2",
 * "codigo_3"...) até ao limite de 64. Por isso consulta primeiro o
 * information_schema e só cria se faltar.
 *  - Índices repetidos de arranques antigos: não são apagados; o log avisa e
 *    mostra o comando para os remover.
 *  - `ER_DUP_ENTRY`: há dados duplicados — emite um aviso e continua sem falhar.
 *  - `ER_TOO_MANY_KEYS`: a tabela já tem 64 índices — avisa e continua.
 * Qualquer outro erro é propagado.
 * @param {import('mysql2/promise').PoolConnection} connection        - Ligação ativa com transação.
 * @param {string} tableName                 - Nome da tabela a alterar.
 * @param {string|string[]} columnNames      - Coluna ou colunas a tornar únicas.
 * @param {string} duplicateWarningMessage   - Mensagem a registar caso existam duplicados.
 */
const ensureUniqueConstraint = async (
  connection,
  tableName,
  columnNames,
  duplicateWarningMessage,
) => {
  const columns = [].concat(columnNames);
  const existentes = await findUniqueIndexes(connection, tableName, columns);

  if (existentes.length > 1) {
    // Fica o índice com nome próprio (uq_...) ou, na falta dele, o original,
    // que é o de nome mais curto.
    const [manter, ...repetidos] = existentes.sort((a, b) =>
      b.startsWith("uq_") - a.startsWith("uq_") || a.length - b.length || a.localeCompare(b));
    console.warn(
      `A tabela ${tableName} tem ${repetidos.length} índice(s) UNIQUE repetido(s) em (${columns.join(", ")}); basta "${manter}". ` +
        `Para os remover: ALTER TABLE \`${tableName}\` ${repetidos.map((nome) => `DROP INDEX \`${nome}\``).join(", ")};`,
    );
  }
  if (existentes.length > 0) return;

  try {
    await connection.query(
      `ALTER TABLE ${tableName} ADD UNIQUE (${columns.join(", ")})`,
    );
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      // Não é possível adicionar UNIQUE: existem valores duplicados
      console.warn(duplicateWarningMessage);
      return;
    }
    if (error.code === "ER_TOO_MANY_KEYS") {
      console.warn(
        `Não foi possível adicionar UNIQUE em ${tableName}(${columns.join(", ")}): limite de 64 índices atingido.`,
      );
      return;
    }
    throw error;
  }
};

/**
 * Lista de instruções DDL para criação das tabelas base do schema.
 * A ordem é relevante: as tabelas com FK devem ser criadas depois das tabelas
 * referenciadas (ex.: Produto após Categoria, Produto_Loja após Produto e Loja).
 * Ordem de dependência:
 *   Utilizador → Lista_compras → Lista_compras_Produto
 *   Categoria → Produto → Produto_Loja, Lista_compras_Produto
 *   Loja → Produto_Loja, Telefone_Loja, Link_Loja
 *   Execucao_Scraping → Oferta_Bruta
 */
const schemaStatements = [
  `
    CREATE TABLE IF NOT EXISTS Utilizador (
      id INT AUTO_INCREMENT PRIMARY KEY,
      p_nome VARCHAR(100) NOT NULL,
      u_nome VARCHAR(100) NOT NULL,
      rua VARCHAR(255) NOT NULL,
      municipio VARCHAR(120) NOT NULL,
      municipio_preferencial VARCHAR(120) NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      data_nascimento DATE NOT NULL,
      palavra_passe VARCHAR(255) NOT NULL,
      genero ENUM('masculino', 'feminino', 'outro') NOT NULL,
      role ENUM('user', 'admin') NOT NULL DEFAULT 'user',
      avatar_path VARCHAR(500) NULL,
      email_verificado TINYINT(1) NOT NULL DEFAULT 0,
      email_verificacao_token VARCHAR(255) NULL,
      email_verificado_em DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      restored_at DATETIME NULL
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Categoria (
      id INT AUTO_INCREMENT PRIMARY KEY,
      nome VARCHAR(255) NOT NULL UNIQUE,
      description TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP NULL
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Loja (
      id INT AUTO_INCREMENT PRIMARY KEY,
      -- nif/email nullable: lojas de scraping são criadas sem NIF
      -- (padrão já existente na base de dados de produção)
      nif VARCHAR(255) NULL UNIQUE,
      nome VARCHAR(255) NOT NULL,
      endereco VARCHAR(255) NOT NULL,
      municipio VARCHAR(255) NOT NULL,
      email VARCHAR(255) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP NULL
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Produto (
      id INT AUTO_INCREMENT PRIMARY KEY,
      nome VARCHAR(150) NOT NULL,
      marca VARCHAR(120) NOT NULL,
      data_validade DATE NULL,
      descricao TEXT NULL,
      id_categoria INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      restored_at DATETIME NULL,
      CONSTRAINT fk_produto_categoria
        FOREIGN KEY (id_categoria)
        REFERENCES Categoria(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Produto_Loja (
      id INT AUTO_INCREMENT PRIMARY KEY,
      id_produto INT NOT NULL,
      id_loja INT NOT NULL,
      quantidade INT NOT NULL DEFAULT 0,
      preco DECIMAL(10,2) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      restored_at DATETIME NULL,
      CONSTRAINT fk_produtoloja_produto
        FOREIGN KEY (id_produto)
        REFERENCES Produto(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
      CONSTRAINT fk_produtoloja_loja
        FOREIGN KEY (id_loja)
        REFERENCES Loja(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
      CONSTRAINT uq_produtoloja_produto_loja UNIQUE (id_produto, id_loja)
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Historico_Preco (
      id INT AUTO_INCREMENT PRIMARY KEY,
      id_produto_loja INT NOT NULL,
      preco DECIMAL(10,2) NOT NULL,
      registado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_historicopreco_produtoloja FOREIGN KEY (id_produto_loja)
        REFERENCES Produto_Loja(id) ON UPDATE CASCADE ON DELETE CASCADE
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Alerta_Preco (
      id INT AUTO_INCREMENT PRIMARY KEY,
      id_utilizador INT NOT NULL,
      id_produto INT NOT NULL,
      preco_alvo DECIMAL(10,2) NOT NULL,
      ativo TINYINT(1) NOT NULL DEFAULT 1,
      notificado_em DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      CONSTRAINT fk_alertapreco_utilizador FOREIGN KEY (id_utilizador) REFERENCES Utilizador(id) ON UPDATE CASCADE ON DELETE CASCADE,
      CONSTRAINT fk_alertapreco_produto FOREIGN KEY (id_produto) REFERENCES Produto(id) ON UPDATE CASCADE ON DELETE CASCADE,
      CONSTRAINT uq_alerta_utilizador_produto UNIQUE (id_utilizador, id_produto)
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Favorito (
      id INT AUTO_INCREMENT PRIMARY KEY,
      id_utilizador INT NOT NULL,
      id_produto INT NOT NULL,
      preco_no_momento DECIMAL(10,2) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_favorito_utilizador FOREIGN KEY (id_utilizador) REFERENCES Utilizador(id) ON UPDATE CASCADE ON DELETE CASCADE,
      CONSTRAINT fk_favorito_produto FOREIGN KEY (id_produto) REFERENCES Produto(id) ON UPDATE CASCADE ON DELETE CASCADE,
      CONSTRAINT uq_favorito_utilizador_produto UNIQUE (id_utilizador, id_produto)
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Avaliacao_Loja (
      id INT AUTO_INCREMENT PRIMARY KEY,
      id_utilizador INT NOT NULL,
      id_loja INT NOT NULL,
      nota TINYINT NOT NULL,
      comentario VARCHAR(500) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      CONSTRAINT fk_avaliacao_utilizador FOREIGN KEY (id_utilizador) REFERENCES Utilizador(id) ON UPDATE CASCADE ON DELETE CASCADE,
      CONSTRAINT fk_avaliacao_loja FOREIGN KEY (id_loja) REFERENCES Loja(id) ON UPDATE CASCADE ON DELETE RESTRICT,
      CONSTRAINT uq_avaliacao_utilizador_loja UNIQUE (id_utilizador, id_loja),
      CONSTRAINT chk_avaliacao_nota CHECK (nota BETWEEN 1 AND 5)
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Utilizador_OAuth (
      id INT AUTO_INCREMENT PRIMARY KEY,
      id_utilizador INT NOT NULL,
      provider ENUM('google','apple') NOT NULL,
      provider_user_id VARCHAR(255) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_oauth_utilizador FOREIGN KEY (id_utilizador) REFERENCES Utilizador(id) ON UPDATE CASCADE ON DELETE CASCADE,
      CONSTRAINT uq_oauth_provider_uid UNIQUE (provider, provider_user_id)
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Lista_compras (
      id INT AUTO_INCREMENT PRIMARY KEY,
      nome VARCHAR(255) NOT NULL,
      descricao TEXT NULL,
      id_cliente INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      restored_at DATETIME NULL,
      CONSTRAINT fk_listacompras_cliente
        FOREIGN KEY (id_cliente)
        REFERENCES Utilizador(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Lista_compras_Produto (
      id INT AUTO_INCREMENT PRIMARY KEY,
      id_lista INT NOT NULL,
      id_produto INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      restored_at DATETIME NULL,
      CONSTRAINT fk_lcp_lista
        FOREIGN KEY (id_lista)
        REFERENCES Lista_compras(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
      CONSTRAINT fk_lcp_produto
        FOREIGN KEY (id_produto)
        REFERENCES Produto(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Telefone_Loja (
      id INT AUTO_INCREMENT PRIMARY KEY,
      n_telefone VARCHAR(20) NOT NULL,
      id_loja INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      restored_at DATETIME NULL,
      CONSTRAINT fk_telefoneloja_loja
        FOREIGN KEY (id_loja)
        REFERENCES Loja(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `,
  `
    CREATE TABLE IF NOT EXISTS Link_Loja (
      id INT AUTO_INCREMENT PRIMARY KEY,
      link VARCHAR(500) NOT NULL,
      id_loja INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      restored_at DATETIME NULL,
      CONSTRAINT fk_linkloja_loja
        FOREIGN KEY (id_loja)
        REFERENCES Loja(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `,
  // Contrato com o motor de recolha em Go (ver motor/README.md). O motor só
  // escreve nestas duas tabelas; o resto da base de dados é do Node.
  `
    CREATE TABLE IF NOT EXISTS Execucao_Scraping (
      id INT AUTO_INCREMENT PRIMARY KEY,
      loja_codigo VARCHAR(50) NOT NULL,
      motor ENUM('node', 'go') NOT NULL DEFAULT 'go',
      -- 1 = recolha só para comparar motores; o importador nunca lhe toca
      sombra TINYINT(1) NOT NULL DEFAULT 0,
      estado ENUM('pendente', 'em_curso', 'concluida', 'falhou', 'bloqueada') NOT NULL DEFAULT 'pendente',
      -- 1 = a loja foi percorrida por inteiro: o que não apareceu deixou de existir
      catalogo_completo TINYINT(1) NOT NULL DEFAULT 0,
      pedida_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      iniciada_em DATETIME NULL,
      -- Sinal de vida do motor; parado há minutos significa execução abandonada
      batimento_em DATETIME NULL,
      terminada_em DATETIME NULL,
      tentativas INT NOT NULL DEFAULT 0,
      executor VARCHAR(100) NULL,
      total_ofertas INT NOT NULL DEFAULT 0,
      -- Motivo da falha ou, numa execução concluída, avisos (ex.: secções falhadas)
      erro VARCHAR(1000) NULL,
      importada_em DATETIME NULL,
      -- A base de dados garante uma só execução em curso por loja
      loja_em_curso VARCHAR(50) GENERATED ALWAYS AS (IF(estado = 'em_curso', loja_codigo, NULL)) STORED,
      CONSTRAINT uq_execucao_loja_em_curso UNIQUE (loja_em_curso),
      INDEX ix_execucao_estado (motor, estado, id),
      INDEX ix_execucao_loja (loja_codigo, motor, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `,
  `
    CREATE TABLE IF NOT EXISTS Oferta_Bruta (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      id_execucao INT NOT NULL,
      loja_codigo VARCHAR(50) NOT NULL,
      -- SKU ou ID na loja; distingue maiúsculas
      id_externo VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
      nome VARCHAR(500) NOT NULL,
      marca VARCHAR(255) NULL,
      referencia VARCHAR(255) NULL,
      cor VARCHAR(120) NULL,
      categoria_origem VARCHAR(1000) NULL,
      -- NULL quando a loja não mostra o preço
      preco DECIMAL(12,2) NULL,
      moeda CHAR(3) NOT NULL DEFAULT 'AOA',
      em_stock TINYINT(1) NOT NULL,
      -- NULL quando a loja só diz se há ou não
      quantidade INT NULL,
      url VARCHAR(1000) NULL,
      imagem VARCHAR(1000) NULL,
      origem VARCHAR(50) NULL,
      recolhida_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      processada_em DATETIME NULL,
      -- Preenchido pelo importador quando a oferta não é aproveitável
      motivo_rejeicao VARCHAR(255) NULL,
      CONSTRAINT uq_oferta_execucao_externo UNIQUE (id_execucao, id_externo),
      CONSTRAINT fk_ofertabruta_execucao FOREIGN KEY (id_execucao)
        REFERENCES Execucao_Scraping(id) ON UPDATE CASCADE ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `,
];

const initializeDatabaseSchema = async () => {
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();

    for (const statement of schemaStatements) {
      // Running schema statements sequentially preserves FK dependency order.
      await connection.query(statement);
    }

    await ensureColumnExists(connection, "Categoria", "description TEXT");
    await ensureColumnExists(
      connection,
      "Alerta_Preco",
      "visto TINYINT(1) NOT NULL DEFAULT 0",
    );
    await ensureUniqueConstraint(
      connection,
      "Categoria",
      "nome",
      "Não foi possível adicionar a constraint UNIQUE no campo nome devido a entradas duplicadas existentes.",
    );

    // Adicionar campos de perfil para Utilizador
    await ensureColumnExists(
      connection,
      "Utilizador",
      "municipio_preferencial VARCHAR(120) NULL",
    );
    await ensureColumnExists(
      connection,
      "Utilizador",
      "avatar_path VARCHAR(500) NULL",
    );
    await ensureColumnExists(
      connection,
      "Utilizador",
      "email_verificado TINYINT(1) NOT NULL DEFAULT 0",
    );
    await ensureColumnExists(
      connection,
      "Utilizador",
      "email_verificacao_token VARCHAR(255) NULL",
    );
    await ensureColumnExists(
      connection,
      "Utilizador",
      "email_verificado_em DATETIME NULL",
    );
    await ensureColumnExists(
      connection,
      "Utilizador",
      "email_verificacao_expira_em DATETIME NULL",
    );
    await connection.query(
      "UPDATE Utilizador SET email_verificado = 1 WHERE email_verificado = 0 AND email_verificacao_token IS NULL",
    );

    await ensureColumnExists(connection, "Loja", "nif VARCHAR(255) NULL");
    await ensureColumnExists(connection, "Loja", "municipio VARCHAR(255) NULL");
    await ensureColumnExists(connection, "Loja", "email VARCHAR(255) NULL");
    await ensureColumnExists(connection, "Loja", "codigo VARCHAR(50) NULL");
    await ensureUniqueConstraint(
      connection,
      "Loja",
      "nif",
      "Não foi possível adicionar a constraint UNIQUE no campo nif devido a entradas duplicadas existentes.",
    );
    await ensureUniqueConstraint(connection, "Loja", "codigo", "Não foi possível adicionar a constraint UNIQUE no campo codigo devido a entradas duplicadas existentes.");

    await ensureColumnExists(connection, "Produto", "data_validade DATE NULL");
    await ensureColumnExists(connection, "Produto", "descricao TEXT NULL");
    await ensureColumnExists(connection, "Produto", "id_categoria INT NULL");
    await ensureColumnExists(connection, "Produto", "deleted_at DATETIME NULL");
    await ensureColumnExists(
      connection,
      "Produto",
      "restored_at DATETIME NULL",
    );

    await ensureColumnExists(
      connection,
      "Produto_Loja",
      "quantidade INT NOT NULL DEFAULT 0",
    );
    await ensureColumnExists(
      connection,
      "Produto_Loja",
      "preco DECIMAL(10,2) NOT NULL DEFAULT 0.00",
    );
    await ensureColumnExists(
      connection,
      "Produto_Loja",
      "deleted_at DATETIME NULL",
    );
    await ensureColumnExists(
      connection,
      "Produto_Loja",
      "restored_at DATETIME NULL",
    );
    await ensureColumnExists(connection, "Produto_Loja", "link VARCHAR(500) NULL");
    await ensureColumnExists(connection, "Produto_Loja", "imagem VARCHAR(500) NULL");
    await ensureColumnExists(connection, "Produto_Loja", "moeda VARCHAR(10) NOT NULL DEFAULT 'AOA'");
    await ensureColumnExists(connection, "Produto_Loja", "data_atualizacao DATETIME NULL");
    // Tal como a loja publica: provas para o matching e cor da oferta escolhida.
    await ensureColumnExists(connection, "Produto_Loja", "nome_origem VARCHAR(255) NULL");
    await ensureColumnExists(connection, "Produto_Loja", "referencia VARCHAR(120) NULL");
    await ensureColumnExists(connection, "Produto_Loja", "cor VARCHAR(60) NULL");
    // Moeda única: AKZ e AOZ são o mesmo kwanza. updated_at não muda, porque o
    // site o mostra como data de actualização do preço.
    await connection.query("ALTER TABLE Produto_Loja ALTER COLUMN moeda SET DEFAULT 'AOA'");
    await connection.query(
      "UPDATE Produto_Loja SET moeda = 'AOA', updated_at = updated_at WHERE moeda IN ('AKZ', 'AOZ')",
    );

    /*
     * Padrão try/catch para ALTER TABLE de FK:
     * Ignora ER_DUP_KEYNAME (constraint já existe), ER_FK_DUP_NAME
     * (nome de FK duplicado) e ER_CANT_CREATE_TABLE (já criada internamente).
     * Qualquer outro erro é propagado e faz rollback da transação.
     */
    try {
      await connection.query(
        "ALTER TABLE Produto ADD CONSTRAINT fk_produto_categoria FOREIGN KEY (id_categoria) REFERENCES Categoria(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    try {
      await connection.query(
        "ALTER TABLE Produto_Loja ADD CONSTRAINT fk_produtoloja_produto FOREIGN KEY (id_produto) REFERENCES Produto(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    try {
      await connection.query(
        "ALTER TABLE Produto_Loja ADD CONSTRAINT fk_produtoloja_loja FOREIGN KEY (id_loja) REFERENCES Loja(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    await ensureUniqueConstraint(
      connection,
      "Produto_Loja",
      ["id_produto", "id_loja"],
      "Não foi possível adicionar UNIQUE em Produto_Loja(id_produto, id_loja) devido a dados duplicados existentes.",
    );

    await ensureColumnExists(
      connection,
      "Lista_compras",
      "descricao TEXT NULL",
    );
    await ensureColumnExists(
      connection,
      "Lista_compras",
      "deleted_at DATETIME NULL",
    );
    await ensureColumnExists(
      connection,
      "Lista_compras",
      "restored_at DATETIME NULL",
    );

    try {
      await connection.query(
        "ALTER TABLE Lista_compras ADD CONSTRAINT fk_listacompras_cliente FOREIGN KEY (id_cliente) REFERENCES Utilizador(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    await ensureColumnExists(
      connection,
      "Lista_compras_Produto",
      "deleted_at DATETIME NULL",
    );
    await ensureColumnExists(
      connection,
      "Lista_compras_Produto",
      "restored_at DATETIME NULL",
    );

    try {
      await connection.query(
        "ALTER TABLE Lista_compras_Produto ADD CONSTRAINT fk_lcp_lista FOREIGN KEY (id_lista) REFERENCES Lista_compras(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    try {
      await connection.query(
        "ALTER TABLE Lista_compras_Produto ADD CONSTRAINT fk_lcp_produto FOREIGN KEY (id_produto) REFERENCES Produto(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    await ensureColumnExists(
      connection,
      "Telefone_Loja",
      "deleted_at DATETIME NULL",
    );
    await ensureColumnExists(
      connection,
      "Telefone_Loja",
      "restored_at DATETIME NULL",
    );

    try {
      await connection.query(
        "ALTER TABLE Telefone_Loja ADD CONSTRAINT fk_telefoneloja_loja FOREIGN KEY (id_loja) REFERENCES Loja(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    await ensureColumnExists(
      connection,
      "Link_Loja",
      "deleted_at DATETIME NULL",
    );
    await ensureColumnExists(
      connection,
      "Link_Loja",
      "restored_at DATETIME NULL",
    );

    try {
      await connection.query(
        "ALTER TABLE Link_Loja ADD CONSTRAINT fk_linkloja_loja FOREIGN KEY (id_loja) REFERENCES Loja(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    } catch (error) {
      if (
        error.code !== "ER_DUP_KEYNAME" &&
        error.code !== "ER_CANT_CREATE_TABLE" &&
        error.code !== "ER_FK_DUP_NAME"
      ) {
        throw error;
      }
    }

    await connection.commit();
    
  // Garantir lojas de scraping com codigo — derivadas do ScraperConfig (fonte única)
  // Migração idempotente: em BDs antigas nif/email eram NOT NULL, o que impedia
  // o seed das lojas de scraping (INSERT falhava em silêncio) e, por arrasto,
  // TODOS os upserts do pipeline (Produto_Loja nunca chegava a ser escrito).
  try {
    await db.query(
      "ALTER TABLE Loja MODIFY COLUMN nif VARCHAR(255) NULL DEFAULT NULL, MODIFY COLUMN email VARCHAR(255) NULL DEFAULT NULL"
    );
  } catch (_) { /* colunas já relaxadas ou tabela inexistente */ }

  let lojasScraper = [
    ['ncr',      'NCR Angola'],
    ['buitanda', 'Buitanda'],
  ];
  try {
    const { SCRAPER_CONFIG } = require('../scrapers/base/ScraperConfig');
    if (SCRAPER_CONFIG && typeof SCRAPER_CONFIG === 'object') {
      lojasScraper = Object.values(SCRAPER_CONFIG)
        .filter((s) => s?.codigo && s?.nome)
        .map((s) => [s.codigo, s.nome]);
    }
  } catch (_) { /* fallback estático acima */ }
  for (const [codigo, nome] of lojasScraper) {
    try {
      await db.query(
        "INSERT INTO Loja (codigo, nome, municipio, endereco, email) VALUES (?, ?, 'Luanda', 'Luanda, Angola', ?) ON DUPLICATE KEY UPDATE nome = VALUES(nome), email = COALESCE(email, VALUES(email))",
        [codigo, nome, `info@${codigo}.ao`]
      );
    } catch (_) {
      try { await db.query('UPDATE Loja SET codigo = ? WHERE nome = ? AND (codigo IS NULL OR codigo = "")', [codigo, nome]); }
      catch (__) {}
    }
  }

  console.log("Schema de base de dados validado com sucesso.");
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

module.exports = {
  initializeDatabaseSchema,
};
