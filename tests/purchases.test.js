import { jest } from '@jest/globals';
import request from 'supertest';

const BUYER_ID = '11111111-1111-4111-8111-111111111111';
const SELLER_ID = '22222222-2222-4222-8222-222222222222';
const PRODUCT_ID = '33333333-3333-4333-8333-333333333333';
const PURCHASE_ID = '44444444-4444-4444-8444-444444444444';

const mockProductRepo = {
  findById: jest.fn(),
};

const mockPurchaseRepo = {
  createWithStockDecrement: jest.fn(),
};

jest.unstable_mockModule('../src/application/repositories/ProductRepository.js', () => ({
  default: mockProductRepo,
}));

jest.unstable_mockModule('../src/application/repositories/PurchaseRepository.js', () => ({
  default: mockPurchaseRepo,
}));

// Authentication is exercised by its own middleware; here a bearer token stands in for it.
jest.unstable_mockModule('../src/interfaces/middlewares/auth.middleware.js', () => ({
  authenticate: (req, res, next) => {
    if (req.headers.authorization !== 'Bearer buyer-token') {
      return res.status(401).json({ message: 'Authentication failed.' });
    }
    req.user = { id: BUYER_ID };
    return next();
  },
}));

const { default: CreatePurchase } = await import('../src/application/use-cases/CreatePurchase.js');
const { createPurchaseSchema } = await import('../src/interfaces/purchases/purchase.validator.js');
const { ValidationError, NotFoundError, ConflictError } = await import(
  '../src/domain/errors/httpErrors.js'
);
const { default: app } = await import('../src/index.js');

const activeProduct = (overrides = {}) => ({
  id: PRODUCT_ID,
  status: 'active',
  price: '19.90',
  stock: 10,
  store: { id: 'store-1', sellerId: SELLER_ID },
  ...overrides,
});

const storedPurchase = (overrides = {}) => ({
  id: PURCHASE_ID,
  buyerId: BUYER_ID,
  sellerId: SELLER_ID,
  productId: PRODUCT_ID,
  quantity: 3,
  unitPrice: '19.90',
  totalAmount: '59.70',
  purchaseDate: new Date('2026-12-10T15:00:00.000Z'),
  ...overrides,
});

beforeEach(() => {
  jest.resetAllMocks();
});

describe('CreatePurchase use case', () => {
  it('creates a purchase with the product price, the seller of its store and the computed total', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct());
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(storedPurchase());

    const purchase = await CreatePurchase.execute({
      buyerId: BUYER_ID,
      productId: PRODUCT_ID,
      quantity: 3,
    });

    expect(mockProductRepo.findById).toHaveBeenCalledWith(PRODUCT_ID);
    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledTimes(1);
    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledWith({
      buyerId: BUYER_ID,
      sellerId: SELLER_ID,
      productId: PRODUCT_ID,
      quantity: 3,
      unitPrice: '19.90',
      totalAmount: '59.70',
    });
    expect(purchase).toEqual(storedPurchase());
  });

  it('defaults the quantity to 1', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct());
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(storedPurchase({ quantity: 1 }));

    await CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID });

    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledWith({
      buyerId: BUYER_ID,
      sellerId: SELLER_ID,
      productId: PRODUCT_ID,
      quantity: 1,
      unitPrice: '19.90',
      totalAmount: '19.90',
    });
  });

  it('computes the total in cents without floating point drift', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct({ price: '0.10' }));
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(storedPurchase());

    await CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 3 });

    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledWith(
      expect.objectContaining({ unitPrice: '0.10', totalAmount: '0.30' })
    );

    mockProductRepo.findById.mockResolvedValue(activeProduct({ price: '1234567.89' }));
    await CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 100 });

    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenLastCalledWith(
      expect.objectContaining({ unitPrice: '1234567.89', totalAmount: '123456789.00' })
    );
  });

  it('rejects a total above what the purchases table can store with a ValidationError and creates nothing', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct({ price: '100000000.00' }));

    await expect(
      CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 100 })
    ).rejects.toBeInstanceOf(ValidationError);
    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('accepts the largest total the purchases table can store', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct({ price: '9999999999.99' }));
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(storedPurchase());

    await CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 1 });

    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledWith(
      expect.objectContaining({ unitPrice: '9999999999.99', totalAmount: '9999999999.99' })
    );
  });

  it('rejects a buyer purchasing from their own store with a ValidationError and creates nothing', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct());

    await expect(
      CreatePurchase.execute({ buyerId: SELLER_ID, productId: PRODUCT_ID, quantity: 1 })
    ).rejects.toBeInstanceOf(ValidationError);

    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('rejects a missing product with a NotFoundError and creates nothing', async () => {
    mockProductRepo.findById.mockResolvedValue(null);

    await expect(
      CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 1 })
    ).rejects.toBeInstanceOf(NotFoundError);

    expect(mockProductRepo.findById).toHaveBeenCalledWith(PRODUCT_ID);
    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('rejects a product that is not active with a NotFoundError and creates nothing', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct({ status: 'paused' }));

    await expect(
      CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 1 })
    ).rejects.toBeInstanceOf(NotFoundError);

    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('answers ConflictError when the conditional decrement finds too little stock', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct({ stock: 1 }));
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(null);

    await expect(
      CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 5 })
    ).rejects.toBeInstanceOf(ConflictError);

    // The product is read again after the zero-row update to tell 404 from 409.
    expect(mockProductRepo.findById).toHaveBeenCalledTimes(2);
    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledTimes(1);
  });

  it('answers NotFoundError when the product stopped being active before the decrement', async () => {
    mockProductRepo.findById
      .mockResolvedValueOnce(activeProduct())
      .mockResolvedValueOnce(activeProduct({ status: 'paused' }));
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(null);

    await expect(
      CreatePurchase.execute({ buyerId: BUYER_ID, productId: PRODUCT_ID, quantity: 1 })
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('purchase validator', () => {
  const validate = (body) => createPurchaseSchema.validate(body);

  it('requires productId', () => {
    expect(validate({ quantity: 1 }).error).toBeDefined();
  });

  it('requires productId to be a UUID', () => {
    expect(validate({ productId: 'not-a-uuid' }).error).toBeDefined();
    expect(validate({ productId: PRODUCT_ID }).error).toBeUndefined();
  });

  it('defaults quantity to 1', () => {
    const { error, value } = validate({ productId: PRODUCT_ID });
    expect(error).toBeUndefined();
    expect(value.quantity).toBe(1);
  });

  it('accepts quantities from 1 to 100 and rejects 0 and 101', () => {
    expect(validate({ productId: PRODUCT_ID, quantity: 1 }).error).toBeUndefined();
    expect(validate({ productId: PRODUCT_ID, quantity: 100 }).error).toBeUndefined();
    expect(validate({ productId: PRODUCT_ID, quantity: 0 }).error).toBeDefined();
    expect(validate({ productId: PRODUCT_ID, quantity: 101 }).error).toBeDefined();
  });

  it('rejects a non-integer quantity', () => {
    expect(validate({ productId: PRODUCT_ID, quantity: 1.5 }).error).toBeDefined();
  });
});

describe('POST /api/purchases', () => {
  const post = (body, token = 'buyer-token') => {
    const req = request(app).post('/api/purchases');
    return (token ? req.set('Authorization', `Bearer ${token}`) : req).send(body);
  };

  it('returns 201 with a JSON:API purchase built from the authenticated buyer only', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct());
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(storedPurchase());

    const res = await post({ productId: PRODUCT_ID, quantity: 3 }).set(
      'x-dev-user-id',
      SELLER_ID
    );

    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({
      type: 'purchases',
      id: PURCHASE_ID,
      attributes: {
        buyerId: BUYER_ID,
        sellerId: SELLER_ID,
        productId: PRODUCT_ID,
        quantity: 3,
        unitPrice: '19.90',
        totalAmount: '59.70',
        purchaseDate: '2026-12-10T15:00:00.000Z',
      },
    });
    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledWith(
      expect.objectContaining({ buyerId: BUYER_ID, quantity: 3 })
    );
  });

  it('accepts the JSON:API request format', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct());
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(storedPurchase({ quantity: 2 }));

    const res = await post({
      data: { type: 'purchases', attributes: { productId: PRODUCT_ID, quantity: 2 } },
    });

    expect(res.status).toBe(201);
    expect(mockPurchaseRepo.createWithStockDecrement).toHaveBeenCalledWith(
      expect.objectContaining({ productId: PRODUCT_ID, quantity: 2 })
    );
  });

  it('returns 401 without a valid token and does not touch the repositories', async () => {
    const res = await post({ productId: PRODUCT_ID }, null);

    expect(res.status).toBe(401);
    expect(mockProductRepo.findById).not.toHaveBeenCalled();
    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('returns 400 for an invalid body and does not touch the repositories', async () => {
    const res = await post({ productId: PRODUCT_ID, quantity: 101 });

    expect(res.status).toBe(400);
    expect(mockProductRepo.findById).not.toHaveBeenCalled();
    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('returns 400 when the buyer is the seller of the product', async () => {
    mockProductRepo.findById.mockResolvedValue(
      activeProduct({ store: { id: 'store-1', sellerId: BUYER_ID } })
    );

    const res = await post({ productId: PRODUCT_ID });

    expect(res.status).toBe(400);
    expect(res.body.errors[0].title).toBe('ValidationError');
    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('returns 404 when the product does not exist or is not active', async () => {
    mockProductRepo.findById.mockResolvedValueOnce(null);
    const missing = await post({ productId: PRODUCT_ID });

    mockProductRepo.findById.mockResolvedValueOnce(activeProduct({ status: 'draft' }));
    const inactive = await post({ productId: PRODUCT_ID });

    expect(missing.status).toBe(404);
    expect(missing.body.errors[0].title).toBe('NotFoundError');
    expect(inactive.status).toBe(404);
    expect(mockPurchaseRepo.createWithStockDecrement).not.toHaveBeenCalled();
  });

  it('returns 409 when the stock is lower than the quantity', async () => {
    mockProductRepo.findById.mockResolvedValue(activeProduct({ stock: 1 }));
    mockPurchaseRepo.createWithStockDecrement.mockResolvedValue(null);

    const res = await post({ productId: PRODUCT_ID, quantity: 5 });

    expect(res.status).toBe(409);
    expect(res.body.errors[0].title).toBe('ConflictError');
  });
});
