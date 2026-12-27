const { verifyToken } = require('../config/jwt');

/**
 * Middleware de autenticação JWT.
 * Lê o token Bearer do header Authorization, verifica-o e, se válido,
 * injeta req.user = { id, email, role } para uso nas rotas protegidas.
 * Retorna 401 se o token estiver ausente, inválido ou expirado.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const authenticate = (req, res, next) => {
  const authHeader = req.headers['authorization'];

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      status: 'error',
      data: null,
      message: 'Acesso negado. Token de autenticacao ausente.'
    });
  }

  const token = authHeader.slice(7); // remove o prefixo "Bearer "

  try {
    const decoded = verifyToken(token);
    req.user = { id: decoded.id, email: decoded.email, role: decoded.role };
    return next();
  } catch (error) {
    const isExpired = error.name === 'TokenExpiredError';
    return res.status(401).json({
      status: 'error',
      data: null,
      message: isExpired
        ? 'Token expirado. Faca login novamente.'
        : 'Token invalido.'
    });
  }
};

/**
 * Autenticação opcional para rotas públicas que personalizam a resposta.
 * Com um token válido injeta req.user; sem token, ou com um inválido ou
 * expirado, o pedido segue como anónimo. Nunca responde 401.
 */
const authenticateOptional = (req, _res, next) => {
  const authHeader = req.headers['authorization'];
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const decoded = verifyToken(authHeader.slice(7));
      req.user = { id: decoded.id, email: decoded.email, role: decoded.role };
    } catch { /* anónimo */ }
  }
  return next();
};

/**
 * Middleware de autorização por role.
 * Deve ser utilizado APÓS o middleware `authenticate`.
 * Retorna 403 se o utilizador autenticado não possuir um dos roles permitidos.
 *
 * @param {...string} roles - Roles com acesso permitido (ex: 'admin', 'user').
 * @returns {import('express').RequestHandler}
 */
const authorize = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({
      status: 'error',
      data: null,
      message: 'Acesso proibido. Permissoes insuficientes.'
    });
  }
  return next();
};


/**
 * Alias conveniente para proteger rotas exclusivamente de administradores.
 * Equivale a authenticate seguido de authorize('admin').
 */
const isAdmin = [
  (req, res, next) => authenticate(req, res, next),
  (req, res, next) => authorize('admin')(req, res, next),
];

/**
 * Só deixa passar o próprio utilizador indicado no parâmetro de rota, ou um admin.
 * Deve ser utilizado APÓS o middleware `authenticate`.
 *
 * @param {string} param - Nome do parâmetro de rota com o ID do utilizador.
 * @returns {import('express').RequestHandler}
 */
const selfOrAdmin = (param) => (req, res, next) => {
  const isSelf = Number(req.user.id) === Number(req.params[param]);
  if (!isSelf && req.user.role !== 'admin') {
    return res.status(403).json({
      status: 'error',
      data: null,
      message: 'Acesso proibido. Permissoes insuficientes.'
    });
  }
  return next();
};

module.exports = { authenticate, authenticateOptional, authorize, isAdmin, selfOrAdmin };
