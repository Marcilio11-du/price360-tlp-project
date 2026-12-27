const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// Lê o segredo e o tempo de expiração das variáveis de ambiente.
// JWT_SECRET é obrigatório em produção; JWT_EXPIRES_IN usa '24h' por omissão.
// O valor de exemplo é público (está no repositório), por isso não conta como segredo.
const EXAMPLE_SECRET = 'troque_este_valor_por_um_seguro';

const hasSecret = Boolean(process.env.JWT_SECRET);
const isSafeSecret = hasSecret && process.env.JWT_SECRET !== EXAMPLE_SECRET;

if (!isSafeSecret) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Define um JWT_SECRET próprio nas variáveis de ambiente antes de arrancar em produção.');
  }
  console.warn(
    hasSecret
      ? '[AVISO DE SEGURANCA] JWT_SECRET tem o valor de exemplo, que é público. Troca-o no .env.'
      : '[AVISO DE SEGURANCA] JWT_SECRET não definido: a usar um segredo aleatório. As sessões perdem-se ao reiniciar.'
  );
}

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '24h';

/**
 * Gera um token JWT assinado com o payload fornecido.
 * @param {object} payload - Dados a incluir no token (id, email, role).
 * @returns {string} Token JWT assinado.
 */
const signToken = (payload) => jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });

/**
 * Verifica e descodifica um token JWT.
 * @param {string} token - Token JWT a verificar.
 * @returns {object} Payload descodificado se o token for válido.
 * @throws {JsonWebTokenError} Se o token for inválido.
 * @throws {TokenExpiredError} Se o token estiver expirado.
 */
const verifyToken = (token) => jwt.verify(token, JWT_SECRET);

module.exports = { signToken, verifyToken };
