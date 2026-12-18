// Match the API's integer-cent calculation using the original order lines.
export function returnSelection(items, selected) {
  const entries = Object.entries(selected);
  if (!entries.length) return { error: 'Select at least one item to return.' };
  let cents = 0;
  for (const [id, qty] of entries) {
    const item = items.find((line) => line.id === id);
    if (!item || !Number.isInteger(qty) || qty < 1 || qty > item.qty)
      return { error: 'Choose a valid quantity for each selected item.' };
    cents += Math.round(item.price * 100) * qty;
  }
  return { amount: cents / 100 };
}
