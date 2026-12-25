export function validateProfile({ name, email, home, taxId = '' }) {
  const fields = {
    name: name.trim(),
    email: email.trim().toLowerCase(),
    home: home.trim(),
    taxId: taxId.trim(),
  };
  const errors = {};
  if (!fields.name || fields.name.length > 160)
    errors.name = 'Enter your full name (maximum 160 characters).';
  if (
    fields.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)
  )
    errors.email = 'Enter a valid email address.';
  if (home.length > 500)
    errors.home = 'Use at most 500 characters for your home address.';
  if (fields.taxId.length > 40)
    errors.taxId = 'Use at most 40 characters for your tax ID.';
  return { fields, errors };
}

export const guestKey = 'takistir-preview:wishlist';

export function readGuestWishlist() {
  try {
    const ids = JSON.parse(localStorage.getItem(guestKey));
    return Array.isArray(ids)
      ? [...new Set(ids.filter((id) => typeof id === 'string'))]
      : [];
  } catch {
    return [];
  }
}

export function saveGuestWishlist(ids) {
  try {
    localStorage.setItem(guestKey, JSON.stringify(ids));
    return true;
  } catch {
    return false;
  }
}

export function wishlistFor(snapshot, guestIds) {
  if (!snapshot) return [];
  const { user, products, wishlist } = snapshot;
  if (user && user.role !== 'customer') return [];
  const ids = new Set(user ? wishlist : guestIds);
  return products.filter((p) => !p.archived && ids.has(p.id)).map((p) => p.id);
}
