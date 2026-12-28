export function completeLook(products, current, looks, cart = []) {
  const inCart = new Set(cart.map((item) => item.id));
  const available = new Map(
    products
      .filter((p) => !p.archived && p.stock > 0 && Number.isFinite(p.price))
      .map((p) => [p.id, p]),
  );
  const ids = new Set();
  for (const look of looks) {
    if (!look.ids.includes(current.id)) continue;
    for (const id of look.ids) {
      if (id !== current.id && !inCart.has(id) && available.has(id))
        ids.add(id);
    }
  }
  return [...ids].slice(0, 4).map((id) => available.get(id));
}
