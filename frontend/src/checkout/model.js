export function validateAddress(input = {}) {
  const address = {};
  const errors = {};
  for (const [key, label, max] of [
    ['name', 'Full name', 160],
    ['street', 'Street address', 300],
    ['city', 'City', 160],
    ['postcode', 'Postcode', 20],
    ['phone', 'Phone', 40],
  ]) {
    address[key] = typeof input[key] === 'string' ? input[key].trim() : '';
    if (!address[key] || address[key].length > max)
      errors[key] = `${label} is required (maximum ${max} characters).`;
  }
  if (
    `${address.name} · ${address.street}, ${address.city} ${address.postcode}`
      .length > 600
  )
    errors.street =
      'The complete delivery address must not exceed 600 characters.';
  return { address, errors };
}

export function cartQuote(cart) {
  return {
    items: cart.items
      .map(({ id, qty, price, available }) => ({ id, qty, price, available }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    total: cart.total,
  };
}
export function sameQuote(first, second) {
  return (
    !!first && !!second && JSON.stringify(first) === JSON.stringify(second)
  );
}

// Card fields are formatted while typing, so the customer enters digits only.
export function formatCardNumber(value) {
  return value
    .replace(/\D/g, '')
    .slice(0, 19)
    .replace(/(\d{4})(?=\d)/g, '$1 ');
}
export function formatExpiry(value, deleting = false) {
  const [first, ...rest] = value.split('/');
  let month = first.replace(/\D/g, '');
  let year = rest.join('').replace(/\D/g, '');
  // No month starts with 2-9, and "1/" can only be January.
  if (
    !deleting &&
    (/^[2-9]/.test(month) || (month === '1' && rest.length && !year))
  )
    month = `0${month}`;
  // Editing the month never changes a year that is already behind the slash.
  if (!year) year = month.slice(2);
  month = month.slice(0, 2);
  // A pasted or autofilled "12/2030" keeps the last two digits of the year.
  year = year.length === 4 ? year.slice(2) : year.slice(0, 2);
  // Without this check, the slash would come back each time it is deleted.
  return year || (month.length === 2 && !deleting) ? `${month}/${year}` : month;
}
// Where the cursor belongs after formatting: behind the same digits as before.
export function cursorAfterDigits(value, count, skipSeparator) {
  let index = 0;
  for (let seen = 0; index < value.length && seen < count; index += 1)
    if (/\d/.test(value[index])) seen += 1;
  // With fewer than two digits the month is not complete ("1/30"), so the
  // cursor stays in front of the slash.
  while (
    skipSeparator &&
    count > 1 &&
    index < value.length &&
    /\D/.test(value[index])
  )
    index += 1;
  return index;
}
