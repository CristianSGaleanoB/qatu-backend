import { Router } from 'express';
import PurchaseController from './purchase.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { validate } from '../middlewares/validator.middleware.js';
import { createPurchaseSchema } from './purchase.validator.js';

const router = Router();

router.post(
  '/',
  authenticate,
  validate({ body: createPurchaseSchema }),
  PurchaseController.create
);

export default router;
