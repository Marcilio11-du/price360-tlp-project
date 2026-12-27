/**
 * @module storeLinkRoutes
 * @description Rotas REST para gestão de links (URLs) de lojas (`Link_Loja`).
 * Inclui filtragem por loja e operações de listagem, leitura, criação,
 * atualização, soft delete, restauro e remoção permanente.
 * Leituras do catálogo são públicas; escrita, `/all` e `/deleted` são só para admin.
 * Prefixo registado em app.js: `/api/v1/store-links`
 */

const express = require("express");
const storeLinkController = require("../controllers/storeLinkController");
const { isAdmin } = require("../middlewares/authenticate");
const {
  validateStoreLinkIdParam,
  validateStoreIdParam,
  validateCreateStoreLink,
  validateUpdateStoreLink,
} = require("../middlewares/validateStoreLink");

const router = express.Router();

router.get("/", storeLinkController.getStoreLinks);
router.get("/all", isAdmin, storeLinkController.getAllStoreLinks);
router.get("/deleted", isAdmin, storeLinkController.getDeletedStoreLinks);
router.get(
  "/store/:storeId",
  validateStoreIdParam,
  storeLinkController.getStoreLinksByStore,
);
router.get(
  "/:id",
  validateStoreLinkIdParam,
  storeLinkController.getStoreLinkById,
);
router.post("/", isAdmin, validateCreateStoreLink, storeLinkController.createStoreLink);
router.put(
  "/:id",
  isAdmin,
  validateStoreLinkIdParam,
  validateUpdateStoreLink,
  storeLinkController.updateStoreLink,
);
router.delete(
  "/:id",
  isAdmin,
  validateStoreLinkIdParam,
  storeLinkController.softDeleteStoreLink,
);
router.patch(
  "/:id/restore",
  isAdmin,
  validateStoreLinkIdParam,
  storeLinkController.restoreStoreLink,
);
router.delete(
  "/:id/hard",
  isAdmin,
  validateStoreLinkIdParam,
  storeLinkController.hardDeleteStoreLink,
);

module.exports = router;
