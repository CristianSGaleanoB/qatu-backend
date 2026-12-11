import CreatePurchase from '../../application/use-cases/CreatePurchase.js';
import PurchaseSerializer from '../serializers/PurchaseSerializer.js';
import { AuthenticationError } from '../../domain/errors/httpErrors.js';

class PurchaseController {
  // POST /api/purchases
  async create(req, res, next) {
    try {
      // The buyer is always the authenticated user, never a client-supplied header.
      const buyerId = req.user?.id;
      if (!buyerId) {
        throw new AuthenticationError('Unauthorized');
      }

      const { productId, quantity } = req.body;

      const purchase = await CreatePurchase.execute({
        buyerId,
        productId,
        // The validation middleware does not apply Joi defaults or conversions.
        quantity: quantity === undefined ? 1 : Number(quantity),
      });

      res.status(201).json(new PurchaseSerializer().serialize(purchase));
    } catch (err) {
      next(err);
    }
  }
}

export default new PurchaseController();
