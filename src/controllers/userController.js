/**
 * @module userController
 * @description Handlers HTTP para o CRUD completo de utilizadores.
 * Gere a criação, leitura, actualização, soft delete, restore e hard delete
 * de registos da tabela `Utilizador`.
 */

const bcrypt = require("bcryptjs");
const userModel = require("../models/userModel");
const {
  createVerificationToken,
  buildVerificationExpiry,
  sendVerificationEmail,
} = require("./authController");

/** Número de rondas de salt para o bcrypt; configurável via variável de ambiente. */
const SALT_ROUNDS = Number(process.env.BCRYPT_SALT_ROUNDS || 10);

/** Campos que um utilizador comum pode alterar na própria conta. */
const SELF_EDITABLE_FIELDS = [
  "p_nome",
  "u_nome",
  "rua",
  "municipio",
  "municipio_preferencial",
  "email",
  "data_nascimento",
  "palavra_passe",
  "genero",
  "avatar_path",
];

// --- Utilitários internos ---

/**
 * Extrai e valida o ID do actor a partir do cabeçalho `x-actor-id`.
 * Retorna `null` se o cabeçalho estiver ausente ou contiver um valor inválido.
 *
 * Nota: as colunas de auditoria por utilizador foram removidas do schema,
 * pelo que o valor devolvido não é actualmente utilizado nos handlers —
 * a leitura do cabeçalho fica preservada para possível reintegração futura.
 *
 * @param {import('express').Request} req - Objecto de pedido Express.
 * @returns {number|null} ID inteiro positivo do actor, ou `null`.
 */
const getActorIdFromRequest = (req) => {
  const rawActorId = req.header("x-actor-id");
  if (!rawActorId) return null;

  const actorId = Number(rawActorId);
  if (!Number.isInteger(actorId) || actorId <= 0) return null;

  return actorId;
};

/**
 * Envia uma resposta JSON de sucesso com estrutura normalizada.
 *
 * @param {import('express').Response} res - Objecto de resposta Express.
 * @param {number} statusCode - Código HTTP a enviar (ex: 200, 201).
 * @param {*}      data       - Dados a incluir no campo `data`.
 * @param {string} message    - Mensagem descritiva do resultado.
 * @returns {import('express').Response}
 */
const sendSuccess = (res, statusCode, data, message) => {
  return res.status(statusCode).json({
    status: "success",
    data,
    message,
  });
};

/**
 * Envia uma resposta JSON de erro com estrutura normalizada.
 *
 * @param {import('express').Response} res - Objecto de resposta Express.
 * @param {number}      statusCode - Código HTTP a enviar (ex: 400, 404, 500).
 * @param {string}      message    - Mensagem de erro legível.
 * @param {Array|null}  details    - Lista opcional de detalhes de validação.
 * @returns {import('express').Response}
 */
const sendError = (res, statusCode, message, details = null) => {
  return res.status(statusCode).json({
    status: "error",
    data: null,
    message,
    details,
  });
};

// --- Handlers de leitura ---

/**
 * Lista todos os utilizadores activos (sem soft delete).
 *
 * @route  GET /users
 * @param  {import('express').Request}  _req - Não utilizado.
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const getUsers = async (_req, res) => {
  try {
    const users = await userModel.getAllActiveUsers();
    return sendSuccess(
      res,
      200,
      users.map(userModel.toPublicUser),
      "Utilizadores ativos listados com sucesso.",
    );
  } catch (error) {
    console.error("Erro ao listar utilizadores:", error);
    return sendError(res, 500, "Falha interna ao listar utilizadores.");
  }
};

/**
 * Lista todos os utilizadores, incluindo os marcados como removidos.
 * Destinado a uso administrativo.
 *
 * @route  GET /users/all
 * @param  {import('express').Request}  _req
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const getAllUsers = async (_req, res) => {
  try {
    const users = await userModel.getAllUsers();
    return sendSuccess(
      res,
      200,
      users.map(userModel.toPublicUser),
      "Todos os utilizadores listados com sucesso.",
    );
  } catch (error) {
    console.error("Erro ao listar todos os utilizadores:", error);
    return sendError(
      res,
      500,
      "Falha interna ao listar todos os utilizadores.",
    );
  }
};

/**
 * Lista apenas os utilizadores removidos logicamente (soft deleted).
 *
 * @route  GET /users/deleted
 * @param  {import('express').Request}  _req
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const getDeletedUsers = async (_req, res) => {
  try {
    const users = await userModel.getAllDeletedUsers();
    return sendSuccess(
      res,
      200,
      users.map(userModel.toPublicUser),
      "Utilizadores removidos listados com sucesso.",
    );
  } catch (error) {
    console.error("Erro ao listar utilizadores removidos:", error);
    return sendError(
      res,
      500,
      "Falha interna ao listar utilizadores removidos.",
    );
  }
};

/**
 * Devolve um utilizador activo pelo seu ID.
 *
 * @route  GET /users/:id
 * @param  {import('express').Request}  req - `req.params.id` deve ser inteiro positivo.
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const getUserById = async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const user = await userModel.getUserById(userId);

    if (!user) {
      return sendError(res, 404, "Utilizador nao encontrado.");
    }

    return sendSuccess(
      res,
      200,
      { ...userModel.toPublicUser(user), login_social: await userModel.getSocialProviders(userId) },
      "Utilizador encontrado com sucesso.",
    );
  } catch (error) {
    console.error("Erro ao obter utilizador por id:", error);
    return sendError(res, 500, "Falha interna ao obter utilizador.");
  }
};

// --- Handlers de escrita ---

/**
 * Cria um novo utilizador.
 * Verifica unicidade do email e faz hash da palavra-passe antes de persistir.
 *
 * @route  POST /users
 * @param  {import('express').Request}  req - Body validado por `validateCreateUser`.
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const createUser = async (req, res) => {
  try {
    const payload = req.body;
    // actorId header ignored because audit user-id columns were removed

    const existing = await userModel.getUserByEmail(payload.email);
    if (existing) {
      return sendError(res, 409, "Ja existe um utilizador com este email.");
    }

    // A palavra-passe nunca é guardada em texto simples — é sempre transformada
    // num hash bcrypt com o número de rondas configurado em SALT_ROUNDS.
    const hashedPassword = await bcrypt.hash(
      payload.palavra_passe,
      SALT_ROUNDS,
    );

    const userId = await userModel.createUser({
      ...payload,
      palavra_passe: hashedPassword,
      role: payload.role || "user",
    });

    const createdUser = await userModel.getUserByIdIncludingDeleted(userId);
    return sendSuccess(res, 201, userModel.toPublicUser(createdUser), "Utilizador criado com sucesso.");
  } catch (error) {
    console.error("Erro ao criar utilizador:", error);
    return sendError(res, 500, "Falha interna ao criar utilizador.");
  }
};

/**
 * Actualiza os dados de um utilizador activo.
 * Se a palavra-passe for enviada, é novamente convertida em hash antes de persistir.
 * A unicidade do email é verificada excluindo o próprio utilizador da pesquisa.
 *
 * Um utilizador comum só altera os campos de `SELF_EDITABLE_FIELDS`, e ninguém
 * altera o próprio `role`. Se mudar de email, a conta volta a "não verificada"
 * e o link de confirmação segue para o endereço novo; se o email não puder ser
 * enviado, nada é alterado (caso contrário a conta ficaria bloqueada).
 *
 * Mudar a própria palavra-passe, admin incluído, exige `palavra_passe_actual`:
 * uma sessão roubada não chega para ficar com a conta. Vale também para contas
 * criadas com o Google ou a Apple, que têm uma palavra-passe aleatória: continuam
 * a entrar por aí e não podem definir outra sem recuperação por email.
 *
 * @route  PUT /users/:id
 * @param  {import('express').Request}  req - `req.params.id` + body validado por `validateUpdateUser`.
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const updateUser = async (req, res) => {
  try {
    const userId = Number(req.params.id);
    // A palavra-passe actual só confirma quem pede; nunca chega ao model
    const { palavra_passe_actual: passeActual, ...payload } = req.body;
    // actorId header ignored because audit user-id columns were removed
    const isAdminUser = req.user.role === "admin";

    if (!isAdminUser) {
      const forbidden = Object.keys(payload).filter(
        (field) => !SELF_EDITABLE_FIELDS.includes(field),
      );
      if (forbidden.length > 0) {
        return sendError(
          res,
          403,
          "Não tens permissão para alterar estes campos.",
          forbidden,
        );
      }
    }

    const existingUser = await userModel.getUserById(userId);
    if (!existingUser) {
      return sendError(res, 404, "Utilizador nao encontrado.");
    }

    if (
      userId === Number(req.user.id) &&
      payload.role !== undefined &&
      payload.role !== existingUser.role
    ) {
      return sendError(res, 403, "Não podes alterar o teu próprio role.");
    }

    if (payload.email) {
      const emailInUse = await userModel.getUserByEmailExcludingId(
        payload.email,
        userId,
      );
      if (emailInUse) {
        return sendError(
          res,
          409,
          "Email ja esta a ser usado por outro utilizador.",
        );
      }
    }

    if (payload.palavra_passe) {
      // 400 e não 401: a sessão é válida, o que falhou foi a confirmação
      if (
        userId === Number(req.user.id) &&
        !(await bcrypt.compare(passeActual || "", existingUser.palavra_passe))
      ) {
        return sendError(
          res,
          400,
          passeActual
            ? "A palavra-passe actual não está certa."
            : "Escreve a palavra-passe actual para a mudares.",
        );
      }
      payload.palavra_passe = await bcrypt.hash(
        payload.palavra_passe,
        SALT_ROUNDS,
      );
    }

    // nothing to add here; timestamps are handled by DB

    const emailChanged =
      payload.email !== undefined &&
      payload.email !== String(existingUser.email).toLowerCase();

    if (!isAdminUser && emailChanged) {
      const token = createVerificationToken();
      const emailResult = await sendVerificationEmail(
        { ...existingUser, ...payload },
        token,
      );
      if (!emailResult.sent) {
        return sendError(
          res,
          503,
          "Não foi possível enviar a confirmação para o novo email. O perfil não foi alterado.",
        );
      }
      Object.assign(payload, {
        email_verificado: 0,
        email_verificacao_token: token,
        email_verificado_em: null,
        email_verificacao_expira_em: buildVerificationExpiry(),
      });
    }

    const affectedRows = await userModel.updateUser(userId, payload);
    if (affectedRows === 0) {
      return sendError(
        res,
        400,
        "Nenhum campo valido foi enviado para atualizacao.",
      );
    }

    const updatedUser = await userModel.getUserByIdIncludingDeleted(userId);
    return sendSuccess(
      res,
      200,
      userModel.toPublicUser(updatedUser),
      !isAdminUser && emailChanged
        ? "Perfil guardado. Confirma o novo email através do link que te enviámos."
        : "Utilizador atualizado com sucesso.",
    );
  } catch (error) {
    console.error("Erro ao atualizar utilizador:", error);
    return sendError(res, 500, "Falha interna ao atualizar utilizador.");
  }
};

/**
 * Remove logicamente um utilizador (soft delete), preservando o registo na BD.
 * O utilizador pode ser restaurado posteriormente com `restoreUser`.
 *
 * @route  DELETE /users/:id
 * @param  {import('express').Request}  req - `req.params.id`.
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const deleteUser = async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const existingUser = await userModel.getUserById(userId);
    if (!existingUser) {
      return sendError(res, 404, "Utilizador nao encontrado.");
    }

    await userModel.softDeleteUser(userId);
    const deletedUser = await userModel.getUserByIdIncludingDeleted(userId);
    return sendSuccess(
      res,
      200,
      userModel.toPublicUser(deletedUser),
      "Utilizador removido com sucesso (soft delete).",
    );
  } catch (error) {
    console.error("Erro ao remover utilizador:", error);
    return sendError(res, 500, "Falha interna ao remover utilizador.");
  }
};

/**
 * Restaura um utilizador previamente removido com soft delete.
 * Retorna 409 se o utilizador já estiver activo.
 *
 * @route  PATCH /users/:id/restore
 * @param  {import('express').Request}  req - `req.params.id`.
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const restoreUser = async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const existingUser = await userModel.getUserByIdIncludingDeleted(userId);
    if (!existingUser) {
      return sendError(res, 404, "Utilizador nao encontrado.");
    }

    if (!existingUser.deleted_at) {
      return sendError(res, 409, "Utilizador ja se encontra ativo.");
    }

    await userModel.restoreUser(userId);
    const restoredUser = await userModel.getUserByIdIncludingDeleted(userId);
    return sendSuccess(
      res,
      200,
      userModel.toPublicUser(restoredUser),
      "Utilizador restaurado com sucesso.",
    );
  } catch (error) {
    console.error("Erro ao restaurar utilizador:", error);
    return sendError(res, 500, "Falha interna ao restaurar utilizador.");
  }
};

/**
 * Remove permanentemente um utilizador da base de dados.
 * Operação irreversível; o registo anterior é devolvido na resposta
 * para possível registo de auditoria pelo cliente.
 *
 * @route  DELETE /users/:id/hard
 * @param  {import('express').Request}  req - `req.params.id`.
 * @param  {import('express').Response} res
 * @returns {Promise<void>}
 */
const hardDeleteUser = async (req, res) => {
  try {
    const userId = Number(req.params.id);

    const existingUser = await userModel.getUserByIdIncludingDeleted(userId);
    if (!existingUser) {
      return sendError(res, 404, "Utilizador nao encontrado.");
    }

    await userModel.hardDeleteUser(userId);
    return sendSuccess(
      res,
      200,
      userModel.toPublicUser(existingUser),
      "Utilizador removido permanentemente com sucesso.",
    );
  } catch (error) {
    console.error("Erro ao remover permanentemente utilizador:", error);
    return sendError(
      res,
      500,
      "Falha interna ao remover permanentemente utilizador.",
    );
  }
};

module.exports = {
  getUsers,
  getAllUsers,
  getDeletedUsers,
  getUserById,
  createUser,
  updateUser,
  deleteUser,
  restoreUser,
  hardDeleteUser,
};
