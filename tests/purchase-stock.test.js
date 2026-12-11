import { jest } from '@jest/globals';
import { Op } from 'sequelize';

// The real repositories run against mocked models, so these tests pin the SQL
// guard and the transaction boundaries that keep the stock from being oversold.
const transaction = { id: 'tx' };
const Product = { update: jest.fn() };
const Purchase = { create: jest.fn() };
const sequelize = {
  literal: (sql) => ({ literal: sql }),
  transaction: jest.fn(async (work) => work(transaction)),
};

jest.unstable_mockModule('../src/domain/models/index.js', () => ({
  default: { Product, Purchase, ProductImage: {}, Store: {}, Category: {}, sequelize },
}));

const { default: ProductRepository } = await import('../src/application/repositories/ProductRepository.js');
const { default: PurchaseRepository } = await import('../src/application/repositories/PurchaseRepository.js');

const PRODUCT_ID = '33333333-3333-4333-8333-333333333333';
const purchase = {
  buyerId: 'buyer',
  sellerId: 'seller',
  productId: PRODUCT_ID,
  quantity: 3,
  unitPrice: '19.90',
  totalAmount: '59.70',
};

beforeEach(() => {
  Product.update.mockReset();
  Purchase.create.mockReset();
  sequelize.transaction.mockClear();
});

describe('ProductRepository.decrementStock', () => {
  it('takes the units with one UPDATE guarded by the active status and the available stock', async () => {
    Product.update.mockResolvedValue([1]);

    const taken = await ProductRepository.decrementStock(PRODUCT_ID, 3, { transaction });

    expect(taken).toBe(true);
    expect(Product.update).toHaveBeenCalledTimes(1);
    const [values, options] = Product.update.mock.calls[0];
    expect(values).toEqual({
      stock: { literal: '"stock" - 3' },
      totalSales: { literal: '"total_sales" + 3' },
    });
    expect(options.where).toEqual({ id: PRODUCT_ID, status: 'active', stock: { [Op.gte]: 3 } });
    expect(options.transaction).toBe(transaction);
  });

  it('reports false when no row matched', async () => {
    Product.update.mockResolvedValue([0]);

    await expect(ProductRepository.decrementStock(PRODUCT_ID, 3)).resolves.toBe(false);
  });

  it.each([0, -1, 1.5, '2; DROP TABLE products', NaN])('rejects the quantity %p before reaching SQL', async (quantity) => {
    await expect(ProductRepository.decrementStock(PRODUCT_ID, quantity)).rejects.toThrow(
      'Quantity must be a positive integer.'
    );
    expect(Product.update).not.toHaveBeenCalled();
  });
});

describe('PurchaseRepository.createWithStockDecrement', () => {
  it('decrements and inserts inside the same transaction', async () => {
    Product.update.mockResolvedValue([1]);
    Purchase.create.mockResolvedValue({ id: 'purchase', ...purchase });

    const stored = await PurchaseRepository.createWithStockDecrement(purchase);

    expect(stored).toEqual({ id: 'purchase', ...purchase });
    expect(sequelize.transaction).toHaveBeenCalledTimes(1);
    expect(Product.update.mock.calls[0][1].transaction).toBe(transaction);
    expect(Purchase.create).toHaveBeenCalledWith(purchase, { transaction });
  });

  it('stores nothing and returns null when the stock could not be taken', async () => {
    Product.update.mockResolvedValue([0]);

    await expect(PurchaseRepository.createWithStockDecrement(purchase)).resolves.toBeNull();
    expect(Purchase.create).not.toHaveBeenCalled();
  });

  it('lets a failed insert reject inside the transaction, so the decrement rolls back', async () => {
    Product.update.mockResolvedValue([1]);
    Purchase.create.mockRejectedValue(new Error('insert failed'));

    await expect(PurchaseRepository.createWithStockDecrement(purchase)).rejects.toThrow('insert failed');
    // The error left the transaction callback: Sequelize rolls a managed transaction back on rejection.
    await expect(sequelize.transaction.mock.results[0].value).rejects.toThrow('insert failed');
  });
});
