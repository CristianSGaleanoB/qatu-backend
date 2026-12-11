import db from '../../domain/models/index.js';
import ProductRepository from './ProductRepository.js';

const { Purchase, sequelize } = db;

class PurchaseRepository {
  /**
   * Decrements the product stock and stores the purchase in one transaction.
   * Returns null, with nothing written, when the conditional decrement
   * updates no row (product missing, not active or not enough stock).
   */
  async createWithStockDecrement({
    buyerId,
    sellerId,
    productId,
    quantity,
    unitPrice,
    totalAmount,
  }) {
    return sequelize.transaction(async (transaction) => {
      const decremented = await ProductRepository.decrementStock(productId, quantity, {
        transaction,
      });
      if (!decremented) return null;

      return Purchase.create(
        { buyerId, sellerId, productId, quantity, unitPrice, totalAmount },
        { transaction }
      );
    });
  }
}

export default new PurchaseRepository();
