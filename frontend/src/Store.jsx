import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';
import { createCartClient } from './cart/cart-client.js';
import { submitCredentials } from './auth/model.js';
import { createCheckoutClient } from './checkout/checkout-client.js';
import { StoreContext } from './store-context.js';
import {
  guestKey,
  readGuestWishlist,
  saveGuestWishlist,
  wishlistFor,
} from './profile/model.js';

export { useStore } from './store-context.js';
export function StoreProvider({ children }) {
  const [snapshot, setSnapshot] = useState(null);
  const [connectionError, setConnectionError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const epoch = useRef(0);
  const sequence = useRef(0);
  const sessionUser = useRef(null);
  const [cartClient] = useState(() => createCartClient(api));
  const [checkoutClient] = useState(() =>
    createCheckoutClient({
      request: api,
      cart: cartClient,
      getUser: () => sessionUser.current,
      applyState: apply,
    }),
  );
  const checkout = useSyncExternalStore(
    checkoutClient.subscribe,
    checkoutClient.getSnapshot,
  );
  const cartState = useSyncExternalStore(
    cartClient.subscribe,
    cartClient.getSnapshot,
  );
  const cartItems = cartState.items;
  const cart = cartItems.map(({ id, qty }) => ({ id, qty }));
  const total = cartState.total;
  const [guestWishlist, setGuestWishlist] = useState(readGuestWishlist);
  const [guestStorageFailed, setGuestStorageFailed] = useState(false);
  const [address, setAddress] = useState(null);
  const [toast, setToast] = useState('');
  const [authNotice, setAuthNotice] = useState(null);
  const [chatOpen, setChatOpen] = useState(false);
  const allProducts = snapshot?.products || [];
  const products = allProducts.filter((p) => !p.archived);
  const user = snapshot?.user || null;
  const wishlist = wishlistFor(snapshot, guestWishlist);

  function apply(state) {
    if (sessionUser.current?.id !== state.user?.id) checkoutClient.reset();
    sessionUser.current = state.user;
    cartClient.setOwner(state.user);
    setAuthNotice((current) =>
      current?.userId === state.user?.id ? current : null,
    );
    setSnapshot((current) =>
      current &&
      current.user?.id === state.user?.id &&
      current.revision > state.revision
        ? current
        : state,
    );
  }
  async function refresh() {
    if (pending.current || checkoutClient.getSnapshot().pending) return;
    const version = epoch.current;
    const request = ++sequence.current;
    try {
      const response = await api('/state');
      if (version !== epoch.current || request !== sequence.current) return;
      apply(response.state);
      setConnectionError('');
    } catch (error) {
      if (version === epoch.current && request === sequence.current)
        setConnectionError(error.message);
    } finally {
      if (version === epoch.current && request === sequence.current)
        cartClient.refresh();
    }
  }
  useEffect(() => {
    try {
      // Remove carts left in the browser by the old preview.
      localStorage.removeItem('takistir-preview:cart');
    } catch {
      /* Storage is optional. */
    }
    refresh();
    const timer = setInterval(refresh, 3000);
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      epoch.current += 1;
      cartClient.dispose();
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, []);
  useEffect(() => {
    function syncGuestWishlist(event) {
      if (event.key === guestKey || event.key === null) {
        setGuestWishlist(readGuestWishlist());
        setGuestStorageFailed(false);
      }
    }
    window.addEventListener('storage', syncGuestWishlist);
    return () => window.removeEventListener('storage', syncGuestWishlist);
  }, []);
  useEffect(() => {
    setAddress(null);
  }, [user?.id]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  async function mutate(
    path,
    method,
    body,
    message,
    { showErrorToast = true } = {},
  ) {
    if (
      pending.current ||
      cartClient.getSnapshot().pending ||
      checkoutClient.getSnapshot().pending
    )
      return { error: 'Please wait for the current request to finish.' };
    pending.current = true;
    epoch.current += 1;
    setBusy(true);
    try {
      const response = await api(path, { method, body });
      apply(response.state);
      await cartClient.refresh();
      setConnectionError('');
      if (message) setToast(message);
      return { data: response.data, state: response.state, error: '' };
    } catch (error) {
      if (showErrorToast) setToast(error.message);
      return { error: error.message, status: error.status };
    } finally {
      pending.current = false;
      setBusy(false);
      refresh();
    }
  }
  const managerPath = '/manager';
  async function saveProduct(draft, editingId) {
    // Only Product Manager fields cross the API boundary.
    const fields = [
      'id',
      'name',
      'category',
      'model',
      'serial',
      'description',
      'warranty',
      'distributor',
      'material',
      'stock',
      'image',
      'cost',
      'expectedStock',
    ];
    const body = Object.fromEntries(fields.map((key) => [key, draft[key]]));
    return (
      await mutate(
        `${managerPath}/products${editingId ? `/${encodeURIComponent(editingId)}` : ''}`,
        editingId ? 'PUT' : 'POST',
        body,
        'Product saved.',
      )
    ).error;
  }
  async function removeProduct(id) {
    return (
      await mutate(
        `${managerPath}/products/${encodeURIComponent(id)}`,
        'DELETE',
        undefined,
        'Product removed. Historical orders are retained.',
      )
    ).error;
  }
  async function updateStock(id, stock, expectedStock) {
    return (
      await mutate(
        `${managerPath}/products/${encodeURIComponent(id)}/stock`,
        'PATCH',
        { stock, expectedStock },
        'Stock updated.',
      )
    ).error;
  }
  async function saveSeasonalPicks(productIds) {
    return (
      await mutate(
        `${managerPath}/seasonal-picks`,
        'PUT',
        { productIds },
        'Seasonal picks saved.',
      )
    ).error;
  }
  async function saveLook(look) {
    return (
      await mutate(
        `${managerPath}/looks${look.id ? `/${look.id}` : ''}`,
        look.id ? 'PUT' : 'POST',
        { name: look.name, ids: look.ids },
        'Look saved.',
      )
    ).error;
  }
  async function deleteLook(id) {
    return (
      await mutate(
        `${managerPath}/looks/${id}`,
        'DELETE',
        undefined,
        'Look deleted.',
      )
    ).error;
  }
  async function addCategory(name) {
    return (
      await mutate(
        `${managerPath}/categories`,
        'POST',
        { name },
        'Category added.',
      )
    ).error;
  }
  async function removeCategory(name) {
    return (
      await mutate(
        `${managerPath}/categories/${encodeURIComponent(name)}`,
        'DELETE',
        undefined,
        'Category removed.',
      )
    ).error;
  }
  async function updateOrderStatus(id, status) {
    return (
      await mutate(
        `${managerPath}/orders/${encodeURIComponent(id)}/status`,
        'PATCH',
        { status },
        'Order status updated.',
      )
    ).error;
  }
  async function submitReview(productId, rating, comment) {
    return (
      await mutate(
        '/reviews',
        'POST',
        { productId, rating, comment },
        comment.trim()
          ? 'Your rating is published. Your comment is awaiting approval.'
          : 'Your rating is published.',
      )
    ).error;
  }
  async function moderateReview(id, status) {
    return (
      await mutate(
        `${managerPath}/reviews/${encodeURIComponent(id)}`,
        'PATCH',
        { status },
        `Review ${status.toLowerCase()}.`,
      )
    ).error;
  }
  async function login(
    email,
    password,
    registerName,
    confirmation,
    home,
    taxId,
  ) {
    const result = await submitCredentials(
      { email, password, name: registerName, confirmation, home, taxId },
      mutate,
    );
    if (result.error) return result;
    const cartError =
      result.state.user.role === 'customer'
        ? cartClient.getSnapshot().syncError
        : '';
    const message = [
      result.notice,
      result.profileError,
      cartError
        ? 'You are signed in, but your cart could not be loaded. Open your cart and retry.'
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    setAuthNotice(message ? { userId: result.state.user.id, message } : null);
    return { ...result, cartError };
  }
  async function logout() {
    return (await mutate('/auth/logout', 'POST', {}, 'Signed out.')).error;
  }
  async function updateProfile(fields) {
    return (
      await mutate('/profile', 'PATCH', fields, 'Profile saved.', {
        showErrorToast: false,
      })
    ).error;
  }
  async function cartAction(action, message) {
    if (pending.current) {
      setToast('Please wait for the current request to finish.');
      return false;
    }
    if (
      checkoutClient.getSnapshot().pending ||
      checkoutClient.getSnapshot().uncertain ||
      checkoutClient.getSnapshot().cartSyncError
    ) {
      setToast('Resolve your previous checkout before changing your cart.');
      return false;
    }
    const result = await action();
    setToast(result.error || message);
    return !result.error;
  }
  function addToCart(id, qty = 1) {
    return cartAction(
      () => cartClient.add(id, qty),
      'Product added to your cart.',
    );
  }
  function updateQuantity(id, qty) {
    return cartAction(
      () => cartClient.setQuantity(id, qty),
      qty === 0 ? 'Product removed from your cart.' : 'Cart updated.',
    );
  }
  function clearCart() {
    return cartAction(() => cartClient.clear(), 'Cart cleared.');
  }
  function toggleWishlist(id) {
    if (user?.role === 'customer') {
      return mutate(
        `/wishlist/items/${encodeURIComponent(id)}`,
        wishlist.includes(id) ? 'DELETE' : 'PUT',
        undefined,
        wishlist.includes(id)
          ? 'Removed from wishlist.'
          : 'Saved to your wishlist. We’ll notify you of price drops.',
      );
    }
    if (user) {
      setToast('Sign in as a customer to save products.');
      return;
    }
    const removing = wishlist.includes(id);
    const next = removing
      ? wishlist.filter((item) => item !== id)
      : [...wishlist, id];
    setGuestWishlist(next);
    const saved = saveGuestWishlist(next);
    setGuestStorageFailed(!saved);
    setToast(
      !saved
        ? 'Browser storage unavailable. Changes last until reload.'
        : removing
          ? 'Removed from wishlist.'
          : 'Saved to your wishlist.',
    );
  }
  async function placeOrder(reviewedQuote, payment) {
    if (
      pending.current ||
      cartClient.getSnapshot().pending ||
      checkoutClient.getSnapshot().pending
    )
      return { error: 'Please wait for the current request to finish.' };
    pending.current = true;
    epoch.current += 1;
    try {
      const result = await checkoutClient.submit(
        address,
        reviewedQuote,
        payment,
      );
      if (result.order) setToast(`Order ${result.order.id} confirmed.`);
      else if (result.error) setToast(result.error);
      return result;
    } finally {
      pending.current = false;
      refresh();
    }
  }
  function cancelOrder(id) {
    return mutate(
      `/orders/${encodeURIComponent(id)}/cancel`,
      'POST',
      {},
      'Order cancelled.',
    );
  }
  function requestReturn(id, selected) {
    return mutate(
      `/orders/${encodeURIComponent(id)}/returns`,
      'POST',
      { selected },
      'Return requested.',
    );
  }
  return (
    <StoreContext.Provider
      value={{
        products,
        revision: snapshot?.revision,
        notifications: snapshot?.notifications || [],
        markNotificationRead: (id) =>
          mutate(
            `/notifications/${encodeURIComponent(id)}/read`,
            'PATCH',
            {},
            'Notification marked as read.',
          ),
        salesAction: mutate,
        allProducts,
        categories: snapshot?.categories || [],
        seasonalProductIds: snapshot?.seasonalProductIds || [],
        looks: snapshot?.looks || [],
        orders: snapshot?.orders || [],
        reviews: snapshot?.reviews || [],
        user,
        login,
        logout,
        updateProfile,
        saveProduct,
        removeProduct,
        updateStock,
        saveSeasonalPicks,
        saveLook,
        deleteLook,
        addCategory,
        removeCategory,
        updateOrderStatus,
        submitReview,
        moderateReview,
        cart,
        cartItems,
        total,
        cartReady: cartState.ready,
        cartEnabled: cartState.enabled,
        cartLoading: cartState.loading,
        cartBusy: cartState.pending,
        cartError: cartState.error || cartState.syncError || connectionError,
        cartSyncError: cartState.syncError || connectionError,
        refreshCart: () => cartClient.refresh({ clearError: true }),
        clearCart,
        wishlist,
        guestStorageFailed,
        address,
        setAddress,
        addToCart,
        updateQuantity,
        toggleWishlist,
        placeOrder,
        checkout,
        retryCheckoutCartSync: checkoutClient.retryCartSync,
        acknowledgeCheckout: checkoutClient.acknowledgeReview,
        cancelOrder,
        requestReturn,
        toast,
        setToast,
        chatOpen,
        setChatOpen,
        busy: busy || cartState.pending || checkout.pending,
        connectionError,
      }}
    >
      {snapshot ? (
        <>
          {connectionError && (
            <div className="notice" role="alert">
              {connectionError} Displayed data may be stale.
            </div>
          )}
          {authNotice && (
            <div className="notice auth-notice" role="status">
              <p>{authNotice.message}</p>
              <button
                className="text-button"
                aria-label="Dismiss account notification"
                onClick={() => setAuthNotice(null)}
              >
                Dismiss
              </button>
            </div>
          )}
          {children}
        </>
      ) : (
        <main className="container page">
          <section className="store-connection">
            <img
              width="54"
              src="/assets/takistir-monogram.png"
              alt="Takıştır"
            />
            <h1>
              {connectionError ? 'Store unavailable' : 'Opening the store'}
            </h1>
            <p role={connectionError ? 'alert' : 'status'}>
              {connectionError || 'Loading products and your account…'}
            </p>
            {connectionError && (
              <button className="button" onClick={refresh}>
                Retry connection
              </button>
            )}
          </section>
        </main>
      )}
    </StoreContext.Provider>
  );
}
