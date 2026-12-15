import Joi from 'joi';

export const createPurchaseSchema = Joi.object({
  productId: Joi.string().uuid().required(),
  quantity: Joi.number().integer().min(1).max(100).default(1),
});
