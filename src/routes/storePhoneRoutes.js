/**
 * @module storePhoneRoutes
 * @description Rotas REST para gestão de números de telefone de lojas (`Telefone_Loja`).
 * Inclui filtragem por loja e operações de listagem, leitura, criação,
 * atualização, soft delete, restauro e remoção permanente.
 * Leituras do catálogo são públicas; escrita, `/all` e `/deleted` são só para admin.
 * Prefixo registado em app.js: `/api/v1/store-phones`
 */

const express = require("express");
const storePhoneController = require("../controllers/storePhoneController");
const { isAdmin } = require("../middlewares/authenticate");
const {
  validateStorePhoneIdParam,
  validateStoreIdParam,
  validateCreateStorePhone,
  validateUpdateStorePhone,
} = require("../middlewares/validateStorePhone");

const router = express.Router();

router.get("/", storePhoneController.getStorePhones);
router.get("/all", isAdmin, storePhoneController.getAllStorePhones);
router.get("/deleted", isAdmin, storePhoneController.getDeletedStorePhones);
router.get(
  "/store/:storeId",
  validateStoreIdParam,
  storePhoneController.getStorePhonesByStore,
);
router.get(
  "/:id",
  validateStorePhoneIdParam,
  storePhoneController.getStorePhoneById,
);
router.post(
  "/",
  isAdmin,
  validateCreateStorePhone,
  storePhoneController.createStorePhone,
);
router.put(
  "/:id",
  isAdmin,
  validateStorePhoneIdParam,
  validateUpdateStorePhone,
  storePhoneController.updateStorePhone,
);
router.delete(
  "/:id",
  isAdmin,
  validateStorePhoneIdParam,
  storePhoneController.softDeleteStorePhone,
);
router.patch(
  "/:id/restore",
  isAdmin,
  validateStorePhoneIdParam,
  storePhoneController.restoreStorePhone,
);
router.delete(
  "/:id/hard",
  isAdmin,
  validateStorePhoneIdParam,
  storePhoneController.hardDeleteStorePhone,
);

module.exports = router;
