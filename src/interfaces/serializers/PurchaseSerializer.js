import { Serializer } from 'jsonapi-serializer';

class PurchaseSerializer {
  constructor() {
    this.serializer = new Serializer('purchases', {
      id: 'id',
      keyForAttribute: 'camelCase',
      attributes: [
        'buyerId',
        'sellerId',
        'productId',
        'quantity',
        'unitPrice',
        'totalAmount',
        'purchaseDate',
      ],
      transform: (record) => (record.get ? record.get({ plain: true }) : { ...record }),
    });
  }

  serialize(data) {
    return this.serializer.serialize(data);
  }
}

export default PurchaseSerializer;
