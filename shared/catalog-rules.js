import { products as demoProducts } from './seed.js';

export const productIdPattern = /^[A-Za-z0-9-]{1,40}$/;
export const orderStatuses = ['Processing', 'In transit', 'Delivered'];
export const initialCategories = [
  'Necklaces',
  'Earrings',
  'Rings',
  'Bracelets',
  'Watches',
];
export const productImages = [
  'necklace-card.svg',
  'earrings-card.svg',
  'ring-card.svg',
  'watch-card.svg',
  ...demoProducts.map(({ image }) => image),
];

// Requirement 11: the Product Manager may enter a product's unit cost when
// adding it. Blank (null) means reports use 50% of the paid sale price; 0 is a
// real zero cost.
export function validateCost(cost) {
  if (cost === null || cost === undefined) return '';
  if (
    typeof cost !== 'number' ||
    !Number.isFinite(cost) ||
    cost < 0 ||
    cost > 999999999 ||
    Math.abs(cost * 100 - Math.round(cost * 100)) > 0.00001
  )
    return 'Cost must be blank or a non-negative amount with up to two decimal places (maximum 999,999,999).';
  return '';
}

export function validateProduct(product, products, categories, editingId) {
  const required = [
    'id',
    'name',
    'category',
    'model',
    'serial',
    'description',
    'warranty',
    'distributor',
    'material',
  ];
  if (
    required.some(
      (key) => typeof product[key] !== 'string' || !product[key].trim(),
    )
  )
    return 'Complete all required product fields.';
  if (!productIdPattern.test(product.id))
    return 'Use up to 40 letters, numbers or hyphens for the product ID.';
  if (
    products.some(
      (p) =>
        p.id !== editingId && p.id.toLowerCase() === product.id.toLowerCase(),
    )
  )
    return 'This product ID is already in use, including removed products.';
  if (
    products.some(
      (p) =>
        p.id !== editingId &&
        p.serial.toLowerCase() === product.serial.toLowerCase(),
    )
  )
    return 'Serial numbers must be unique.';
  if (editingId && product.id !== editingId)
    return 'Product IDs cannot be changed.';
  if (!categories.includes(product.category))
    return 'Select an available category.';
  if (
    !Number.isSafeInteger(product.stock) ||
    product.stock < 0 ||
    product.stock > 1000000
  )
    return 'Stock must be a whole number between 0 and 1,000,000.';
  if (!productImages.includes(product.image)) return 'Select a product image.';
  const costError = validateCost(product.cost);
  if (costError) return costError;
  if (
    required.some(
      (key) =>
        product[key].length >
        (key === 'description'
          ? 2000
          : ['model', 'serial', 'warranty'].includes(key)
            ? 100
            : 160),
    )
  )
    return 'A product field exceeds its maximum length.';
  return '';
}

// SCRUM-152: the API refuses a stock change that is based on an outdated number
// and answers with the current one. The manager form reads that number back, so
// the next save is based on the stock the Product Manager has just been shown.
export function stockChangedMessage(stock) {
  return `Stock changed to ${stock}. Review it and save again.`;
}
export function stockFromMessage(message) {
  const match = /^Stock changed to (\d+)\./.exec(message ?? '');
  return match ? Number(match[1]) : null;
}

export function canTransition(current, next) {
  return (
    orderStatuses.includes(current) &&
    orderStatuses.indexOf(next) === orderStatuses.indexOf(current) + 1
  );
}

export function publishedRating(product, reviews) {
  if (product.publishedRating) return product.publishedRating;
  const rated = reviews.filter((r) => r.productId === product.id);
  const count = (product.ratingCount || 0) + rated.length;
  const sum =
    (product.rating || 0) * (product.ratingCount || 0) +
    rated.reduce((total, r) => total + r.rating, 0);
  return { count, rating: count ? (sum / count).toFixed(1) : 'No ratings yet' };
}

// Unpriced products remain discoverable, after priced products in either price order.
export function catalogProducts(
  products,
  {
    category = 'All accessories',
    query = '',
    availability = 'all',
    sort = 'popular',
    material = 'all',
  } = {},
) {
  const search = query.trim().toLowerCase();
  const metal =
    material === 'gold'
      ? /\bgold\b(?![-\s]+tone\b)/i
      : material === 'silver'
        ? /\bsilver\b(?![-\s]+tone\b)/i
        : null;
  return products
    .filter(
      (p) =>
        !p.archived &&
        (category === 'All accessories' || p.category === category) &&
        `${p.name} ${p.description}`.toLowerCase().includes(search) &&
        (!metal || metal.test(p.material ?? '')) &&
        (availability !== 'in-stock' || p.stock > 0),
    )
    .sort((a, b) => {
      if (sort === 'low' || sort === 'high') {
        if (a.price === null || b.price === null)
          return (
            Number(a.price === null) - Number(b.price === null) ||
            a.id.localeCompare(b.id)
          );
        return (
          (sort === 'low' ? a.price - b.price : b.price - a.price) ||
          a.id.localeCompare(b.id)
        );
      }
      return (
        (b.popularity || 0) - (a.popularity || 0) || a.id.localeCompare(b.id)
      );
    });
}
