/**
 * @module userRoutes
 * @description Rotas REST para gestão de utilizadores (`Utilizador`).
 * Expõe operações de listagem, leitura, criação, atualização,
 * soft delete, restauro, remoção permanente e upload de avatar.
 * Prefixo registado em app.js: `/api/v1/users`
 */

const express = require("express");
const userController = require("../controllers/userController");
const avatarController = require("../controllers/avatarController");
const { authenticate, isAdmin, selfOrAdmin } = require("../middlewares/authenticate");
const {
  validateUserIdParam,
  validateCreateUser,
  validateUpdateUser,
} = require("../middlewares/validateUser");
const uploadAvatar = require("../middlewares/multerConfig");

const router = express.Router();

router.get("/", isAdmin, userController.getUsers);
router.get("/all",     isAdmin, userController.getAllUsers);
router.get("/deleted", isAdmin, userController.getDeletedUsers);
router.get("/:id", authenticate, validateUserIdParam, selfOrAdmin("id"), userController.getUserById);
router.post("/", isAdmin, validateCreateUser, userController.createUser);
router.put("/:id", authenticate, validateUserIdParam, selfOrAdmin("id"), validateUpdateUser, userController.updateUser);
router.delete("/:id",        isAdmin, validateUserIdParam, userController.deleteUser);
router.patch("/:id/restore", isAdmin, validateUserIdParam, userController.restoreUser);
router.delete("/:id/hard",   isAdmin, validateUserIdParam, userController.hardDeleteUser);

// Rota de upload de avatar
// Nota: Esta rota deve estar ANTES da rota GET /:id para evitar conflitos de routing
router.post(
  "/:id/upload-avatar",
  authenticate,
  validateUserIdParam,
  selfOrAdmin("id"),
  uploadAvatar.single("avatar"),
  avatarController.uploadUserAvatar,
);

module.exports = router;
