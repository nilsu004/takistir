import { EmptyState, ProductGrid } from '../components.jsx';
import { useStore } from '../Store.jsx';

export function Wishlist() {
  const { products, wishlist, user, guestStorageFailed } = useStore();
  if (user && user.role !== 'customer')
    return (
      <main className="container page">
        <EmptyState
          title="Customer wishlist"
          href="#/account"
          action="My account"
        >
          Sign in with a customer account to save products.
        </EmptyState>
      </main>
    );

  const saved = new Set(wishlist);
  const items = products.filter((product) => saved.has(product.id));
  return (
    <main
      className={items.length ? 'page wishlist-saved' : 'page wishlist-page'}
    >
      <div className="container">
        <h1>Wishlist</h1>
        <div className="wishlist-items">
          <div className="wishlist-summary">
            <p className="wishlist-note">
              {user ? (
                <>
                  Saved to your account. Check{' '}
                  <a href="#/notifications">notifications</a> for price drops.
                </>
              ) : (
                <>
                  {guestStorageFailed
                    ? 'Browser storage is unavailable. Your favourites will be lost on reload.'
                    : 'Guest favourites stay in this browser.'}{' '}
                  <a href="#/login?next=%2Fwishlist">Sign in</a> to see your
                  account wishlist.
                </>
              )}
            </p>
            {items.length > 0 && (
              <span className="eyebrow" role="status">
                {items.length} {items.length === 1 ? 'piece' : 'pieces'} saved
              </span>
            )}
          </div>
          {items.length > 0 ? (
            <ProductGrid products={items} inWishlist />
          ) : (
            <section className="wishlist-empty">
              <h2>Your wishlist is empty</h2>
              <p>Use the heart on a product to save it here.</p>
              <a href="#/catalog" className="button">
                Browse products
              </a>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
