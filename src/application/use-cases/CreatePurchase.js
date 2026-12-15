import ProductRepository from '../repositories/ProductRepository.js';
import PurchaseRepository from '../repositories/PurchaseRepository.js';
import {
  ValidationError,
  NotFoundError,
  ConflictError,
} from '../../domain/errors/httpErrors.js';

const MAX_QUANTITY = 100;
// purchases.total_amount is DECIMAL(12,2): at most 9,999,999,999.99.
const MAX_TOTAL_CENTS = 999_999_999_999;

// DECIMAL values arrive as strings such as "19.90"; integer cents avoid float drift.
function toCents(decimal) {
  const [whole, fraction = ''] = String(decimal).split('.');
  return Number(whole) * 100 + Number(`${fraction}00`.slice(0, 2));
}

function fromCents(cents) {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/**
 * Buys a quantity of an active product for the authenticated buyer.
 * Stock is taken by one conditional UPDATE inside the repository, so
 * concurrent buyers and several backend pods can never oversell.
 */
class CreatePurchase {
  async execute({ buyerId, productId, quantity = 1 }) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      throw new ValidationError(`Quantity must be an integer from 1 to ${MAX_QUANTITY}.`);
    }

    const product = await ProductRepository.findById(productId);
    if (!product || product.status !== 'active') {
      throw new NotFoundError('Product not found.');
    }

    const sellerId = product.store?.sellerId;
    if (!sellerId) {
      throw new ValidationError('Product is not associated with a valid seller.');
    }
    if (buyerId === sellerId) {
      throw new ValidationError('You cannot buy your own product.');
    }

    const unitCents = toCents(product.price);
    if (unitCents * quantity > MAX_TOTAL_CENTS) {
      throw new ValidationError('The purchase total exceeds the supported amount.');
    }

    const purchase = await PurchaseRepository.createWithStockDecrement({
      buyerId,
      sellerId,
      productId,
      quantity,
      unitPrice: fromCents(unitCents),
      totalAmount: fromCents(unitCents * quantity),
    });

    if (!purchase) {
      // No row was updated: read the product again to tell a vanished or
      // inactive product (404) from missing stock (409).
      const current = await ProductRepository.findById(productId);
      if (!current || current.status !== 'active') {
        throw new NotFoundError('Product not found.');
      }
      throw new ConflictError('Insufficient stock for the requested quantity.');
    }

    return purchase;
  }
}

export default new CreatePurchase();
