import { canShop } from './auth/model.js';
import { Recommendations } from './recommendations/Recommendations.jsx';
import { completeLook, readLooks } from './recommendations/select.js';
import { useState } from 'react';
import {
  Button,
  EmptyState,
  Notice,
  ProductGallery,
  ProductGrid,
  Quantity,
} from './components.jsx';
import { money, navigate } from './data.js';
import { catalogProducts, publishedRating } from './manager/model.js';
import { useStore } from './Store.jsx';

const metals = [
  { name: 'Silver', value: 'silver', image: 'emerald-stone-ring.jpg' },
  { name: 'Gold', value: 'gold', image: 'gold-plated-signet-ring.jpg' },
];

export function Home() {
  const { products } = useStore();
  const featured = catalogProducts(products).slice(0, 4);
  return (
    <main className="container home-page">
      <section className="hero" aria-labelledby="campaign-heading">
        <img
          className="hero-art"
          src="/assets/takistir-luna-reveal.jpg"
          alt="Luna Pearl Necklace falling onto a silver tray held by a white-gloved hand"
          width="1672"
          height="941"
          fetchPriority="high"
        />
        <div className="hero-copy">
          <h1 id="campaign-heading">Find your kind of shine.</h1>
          <a className="button" href="#/catalog">
            Explore the collection <span aria-hidden="true">→</span>
          </a>
        </div>
      </section>
      <section className="metal-section" aria-labelledby="metal-heading">
        <h2 id="metal-heading">Are you a silver or gold person?</h2>
        <div className="metal-cards">
          {metals.map(({ name, value, image }) => (
            <a
              key={value}
              className={`metal-card metal-card-${value}`}
              href={`#/catalog?material=${value}`}
            >
              <span>
                {`Shop ${name}`} <span aria-hidden="true">→</span>
              </span>
              <img
                src={`/assets/${image}`}
                alt=""
                width="1000"
                height="872"
                loading="lazy"
              />
            </a>
          ))}
        </div>
      </section>
      {featured.length > 0 && (
        <section className="featured">
          <div className="section-heading">
            <h2>Featured products</h2>
            <a className="text-button" href="#/catalog">
              View all accessories <span aria-hidden="true">→</span>
            </a>
          </div>
          <ProductGrid products={featured} />
        </section>
      )}
    </main>
  );
}

export function SeasonalPicks() {
  const { products, seasonalProductIds } = useStore();
  const picks = seasonalProductIds
    .map((id) => products.find((product) => product.id === id))
    .filter(Boolean);

  return (
    <main className="container page seasonal-page">
      <h1 className="seasonal-heading">Seasonal Picks</h1>
      {picks.length ? (
        <ProductGrid products={picks} />
      ) : (
        <EmptyState title="No seasonal picks available" />
      )}
    </main>
  );
}

export function Catalog({ params }) {
  const { products, categories } = useStore();
  const category = params.get('category') || 'All accessories';
  const availability =
    params.get('availability') === 'in-stock' ? 'in-stock' : 'all';
  const sort = ['low', 'high'].includes(params.get('sort'))
    ? params.get('sort')
    : 'popular';
  const query = params.get('q') || '';
  const requestedMaterial = params.get('material');
  const material = metals.some(({ value }) => value === requestedMaterial)
    ? requestedMaterial
    : 'all';
  function setFilter(key, value) {
    const next = new URLSearchParams(params);
    if (value === 'all' || value === 'popular' || value === 'All accessories')
      next.delete(key);
    else next.set(key, value);
    navigate(`/catalog${next.size ? `?${next}` : ''}`);
  }
  const activeFilters = [
    ['q', query],
    ['category', category !== 'All accessories' && category],
    ['material', metals.find((m) => m.value === material)?.name],
    ['availability', availability === 'in-stock' && 'In stock'],
  ].filter(([, value]) => value);
  const shown = catalogProducts(products, {
    category,
    availability,
    sort,
    query,
    material,
  });
  return (
    <main className="container page">
      <div className="page-heading catalog-heading">
        <div>
          <p className="breadcrumb">
            <a href="#/">Home</a> / Products
          </p>
          <h1>{query ? `Results for “${query}”` : category}</h1>
          <p className="muted" role="status">
            {shown.length} {shown.length === 1 ? 'product' : 'products'}
          </p>
        </div>
        <img
          className="catalog-holiday-art"
          src="/assets/takistir-holiday-fir.jpg"
          alt=""
          width="1440"
          height="810"
        />
      </div>
      <div className="metal-filter" role="group" aria-label="Material">
        <p className="metal-filter-question">
          Are you a{' '}
          <button
            type="button"
            className="metal-option metal-option-gold"
            aria-label="Gold"
            aria-pressed={material === 'gold'}
            onClick={() => setFilter('material', 'gold')}
          >
            gold
          </button>{' '}
          or a{' '}
          <button
            type="button"
            className="metal-option metal-option-silver"
            aria-label="Silver"
            aria-pressed={material === 'silver'}
            onClick={() => setFilter('material', 'silver')}
          >
            silver
          </button>{' '}
          person?
        </p>
        <button
          type="button"
          className="metal-option metal-option-all"
          aria-pressed={material === 'all'}
          onClick={() => setFilter('material', 'all')}
        >
          All
        </button>
      </div>
      <div className="filters">
        <label>
          Category
          <select
            aria-label="Category"
            value={category}
            onChange={(event) => setFilter('category', event.target.value)}
          >
            {[...new Set(['All accessories', ...categories, category])].map(
              (name) => (
                <option key={name}>{name}</option>
              ),
            )}
          </select>
        </label>
        <label>
          Availability
          <select
            aria-label="Availability"
            value={availability}
            onChange={(event) => setFilter('availability', event.target.value)}
          >
            <option value="all">All products</option>
            <option value="in-stock">In stock</option>
          </select>
        </label>
        <label className="sort-filter">
          Sort by
          <select
            aria-label="Sort by"
            value={sort}
            onChange={(event) => setFilter('sort', event.target.value)}
          >
            <option value="popular">Popularity</option>
            <option value="low">Price: low to high</option>
            <option value="high">Price: high to low</option>
          </select>
        </label>
      </div>
      {activeFilters.length > 0 && (
        <div
          className="active-filters"
          role="group"
          aria-label="Active filters"
        >
          {activeFilters.map(([key, label]) => (
            <button
              key={key}
              aria-label={`Remove ${key === 'q' ? 'search' : key}: ${label}`}
              onClick={() => setFilter(key, 'all')}
            >
              {label} <span aria-hidden="true">×</span>
            </button>
          ))}
          {activeFilters.length > 1 && (
            <a className="text-button" href="#/catalog">
              Clear all
            </a>
          )}
        </div>
      )}
      {shown.length ? (
        <ProductGrid products={shown} />
      ) : (
        <EmptyState
          title="No products found"
          href="#/catalog"
          action="Clear filters"
        >
          Try clearing the filters or changing your search.
        </EmptyState>
      )}
    </main>
  );
}

export function Product({ id }) {
  const {
    products,
    addToCart,
    cart,
    cartBusy,
    toggleWishlist,
    wishlist,
    user,
    orders,
    reviews,
    submitReview,
  } = useStore();
  const [look, setLook] = useState([]);
  const [qty, setQty] = useState(1);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const product = products.find((p) => p.id === id);
  if (!product)
    return (
      <main className="container page">
        <EmptyState title="Product not found">
          Browse the catalog to find another accessory.
        </EmptyState>
      </main>
    );
  async function addProduct() {
    if (await addToCart(id, Math.min(qty, product.stock))) {
      setLook(completeLook(products, product, readLooks(), cart));
    }
  }
  const saved = wishlist.includes(id);
  const productReviews = reviews.filter((review) => review.productId === id);
  const customerReviews = productReviews.filter(
    (review) => review.customerId === user?.id && user?.role === 'customer',
  );
  const deliveredPurchases =
    user?.role === 'customer'
      ? orders.filter(
          (order) =>
            order.status === 'Delivered' &&
            order.items.some((item) => item.id === id),
        ).length
      : 0;
  const eligible = customerReviews.length < deliveredPurchases;
  const { rating, count } = publishedRating(product, reviews);
  return (
    <main className="container product-page">
      <p className="breadcrumb">
        <a href="#/">Home</a> /{' '}
        <a href={`#/catalog?category=${encodeURIComponent(product.category)}`}>
          {product.category}
        </a>{' '}
        / {product.name}
      </p>
      <div className="product-detail">
        <ProductGallery key={product.id} product={product} />
        <div className="product-information">
          <p className="eyebrow">{product.collection}</p>
          <h1>{product.name}</h1>
          <a
            className="rating"
            href="#reviews"
            onClick={(event) => {
              event.preventDefault();
              document
                .getElementById('reviews')
                ?.scrollIntoView({ behavior: 'smooth' });
            }}
          >
            {count ? `${rating} / 5 · ${count} ratings` : 'No ratings yet'}
          </a>
          <p className="detail-price">
            {product.originalPrice != null && (
              <>
                <del className="muted">{money(product.originalPrice)}</del>{' '}
              </>
            )}
            {money(product.price)}
            {product.discount > 0 && (
              <span className="badge">{product.discount}% off</span>
            )}
          </p>
          {product.price === null && (
            <p className="muted">
              Available to purchase after Sales Manager pricing.
            </p>
          )}
          <p className="product-description">{product.description}</p>
          <p className={product.stock ? 'stock' : 'out-of-stock'}>
            {product.stock
              ? `${product.stock} in stock · Ships in 1–3 business days`
              : 'Out of stock'}
          </p>
          {canShop(user) && (
            <div className="product-actions">
              <Quantity
                value={Math.min(qty, Math.max(1, product.stock))}
                onChange={setQty}
                max={product.stock}
              />
              <Button
                disabled={cartBusy || !product.stock || product.price === null}
                onClick={addProduct}
              >
                Add to cart
              </Button>
              <Button
                secondary
                aria-label={saved ? 'Remove from wishlist' : 'Add to wishlist'}
                aria-pressed={saved}
                onClick={() => toggleWishlist(id)}
              >
                {saved ? '♥' : '♡'}
              </Button>
            </div>
          )}
          <div className="product-specs">
            <p>
              Product ID: {id} · Model: {product.model}
            </p>
            <p>Serial no: {product.serial}</p>
            <p>
              Warranty: {product.warranty} · Distributor: {product.distributor}
            </p>
            <p>Material: {product.material}</p>
          </div>
        </div>
      </div>
      {canShop(user) && look.length > 0 && (
        <Recommendations
          product={product}
          products={look}
          onClose={() => setLook([])}
        />
      )}
      <section className="reviews-section" id="reviews">
        <div className="section-heading">
          <h2>Customer reviews</h2>
          {eligible && (
            <Button
              secondary
              aria-expanded={reviewOpen && eligible}
              aria-controls="review-form"
              onClick={() => {
                setReviewError('');
                setReviewOpen(!reviewOpen);
              }}
            >
              Write a review
            </Button>
          )}
        </div>
        <Notice>
          Only purchased and delivered products can be reviewed. Star ratings
          appear immediately; comments appear after Product Manager approval.
        </Notice>
        {deliveredPurchases > 0 && !eligible && (
          <p className="muted">
            You have reviewed all your delivered purchases of this product.
          </p>
        )}
        {reviewOpen && eligible && (
          <form
            id="review-form"
            className="panel review-form"
            onSubmit={async (event) => {
              event.preventDefault();
              setReviewError('');
              const data = new FormData(event.currentTarget);
              const error = await submitReview(
                id,
                Number(data.get('rating')),
                String(data.get('comment')),
              );
              if (error) {
                setReviewError(error);
                return;
              }
              setReviewOpen(false);
            }}
          >
            <label className="field">
              Rating
              <select name="rating" aria-label="Rating" required>
                <option value="5">5 stars</option>
                <option value="4">4 stars</option>
                <option value="3">3 stars</option>
                <option value="2">2 stars</option>
                <option value="1">1 star</option>
              </select>
            </label>
            <label className="field">
              Comment (optional)
              <textarea name="comment" maxLength={500} />
            </label>
            {reviewError && <Notice error>{reviewError}</Notice>}
            <Button type="submit">Submit review</Button>
          </form>
        )}
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Rating</th>
                <th>Review</th>
                <th>Customer</th>
              </tr>
            </thead>
            <tbody>
              {productReviews
                .filter(
                  (review) => review.status === 'Approved' && review.comment,
                )
                .map((review) => (
                  <tr key={review.id}>
                    <td
                      data-label="Rating"
                      aria-label={`${review.rating} out of 5 stars`}
                    >
                      {'★'.repeat(review.rating)}
                    </td>
                    <td data-label="Review" className="review-comment">
                      {review.comment}
                    </td>
                    <td data-label="Customer">
                      {review.author?.slice(0, 1)}*** · Verified purchase
                    </td>
                  </tr>
                ))}
              {!productReviews.some(
                (review) => review.status === 'Approved' && review.comment,
              ) && (
                <tr>
                  <td colSpan={3}>No published comments yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {customerReviews.some((review) => review.status === 'Pending') && (
          <p className="muted">
            Your rating is published. Your comment is awaiting approval.
          </p>
        )}
      </section>
    </main>
  );
}

export { Cart } from './cart/Cart.jsx';

export { Wishlist } from './profile/Wishlist.jsx';

export function Info({ section }) {
  const { setChatOpen, user } = useStore();
  const content = {
    contact: [
      'Contact',
      canShop(user)
        ? 'For help with products, delivery or an order, start a conversation with our support team.'
        : 'Guests and customers can contact the support team through live chat.',
    ],
    returns: [
      'Delivery and returns',
      'Orders ship in 1–3 business days. Delivered items may be returned within 30 days of purchase. Select eligible items from your order details. Refunds use the original amount paid and are reviewed after the returned items arrive.',
    ],
    privacy: [
      'Privacy',
      'Your cart is stored by the API; guests use a browser cookie and signed-in customers use their account. Guest favourites stay in this browser. Customer wishlists are saved to the signed-in account for discount notifications. Your tax ID is optional; it is saved to your account and shown on your invoices. The API checks demo card details for payment and never stores the full card number or security code.',
    ],
  }[section];
  if (!content)
    return (
      <main className="container page">
        <EmptyState title="Page not found" />
      </main>
    );
  return (
    <main className="container page narrow-page">
      <h1>{content[0]}</h1>
      <p>{content[1]}</p>
      {user?.role === 'support-agent' && <a href="#/support">Support inbox</a>}
      {canShop(user) && (
        <Button onClick={() => setChatOpen(true)}>Contact support</Button>
      )}
    </main>
  );
}
