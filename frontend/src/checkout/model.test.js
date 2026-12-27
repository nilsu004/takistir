import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAddress,
  cardNumberPattern,
  cartQuote,
  cursorAfterDigits,
  formatCardNumber,
  formatExpiry,
  formatInput,
  sameQuote,
} from './model.js';

const address = {
  name: 'Deniz',
  street: 'Test Sokak 1',
  city: 'İstanbul',
  postcode: '34000',
  phone: '+90 555 010 20 30',
};
test('delivery fields are trimmed and unrelated payment fields are never retained', () => {
  const result = validateAddress({
    ...address,
    name: ' Deniz ',
    phone: `  ${address.phone}  `,
    cardnumber: '4242424242424242',
    securitycode: '123',
  });
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.address, address);
});
test('blank, malformed and oversized delivery fields are rejected', () => {
  for (const [key, max] of [
    ['name', 160],
    ['street', 300],
    ['city', 160],
    ['postcode', 20],
    ['phone', 40],
  ])
    for (const value of ['', ' ', null, 'a'.repeat(max + 1)])
      assert(validateAddress({ ...address, [key]: value }).errors[key]);
});
test('the complete address fits the database delivery-address boundary', () => {
  const result = validateAddress({
    name: 'a'.repeat(160),
    street: 'a'.repeat(300),
    city: 'a'.repeat(160),
    postcode: '12345',
  });
  assert.match(result.errors.street, /600/);
});
test('reviewed quotes ignore display order but detect quantity, price, availability and total changes', () => {
  const a = { id: 'A', qty: 1, price: 10, available: true };
  const b = { id: 'B', qty: 2, price: 20, available: true };
  const quote = cartQuote({ items: [a, b], total: 50 });
  assert(sameQuote(quote, cartQuote({ items: [b, a], total: 50 })));
  for (const change of [{ qty: 2 }, { price: 11 }, { available: false }])
    assert(
      !sameQuote(
        quote,
        cartQuote({ items: [{ ...a, ...change }, b], total: 50 }),
      ),
    );
  assert(!sameQuote(quote, cartQuote({ items: [a, b], total: 51 })));
});

test('card numbers are grouped by four while typing', () => {
  for (const [typed, shown] of [
    ['', ''],
    ['4242', '4242'],
    ['42424', '4242 4'],
    ['4242424242424242', '4242 4242 4242 4242'],
    ['4242-4242-4242-4242', '4242 4242 4242 4242'],
    ['4242 4242 4242 4242', '4242 4242 4242 4242'],
    ['4242 ', '4242'],
    ['42a4', '424'],
    ['378282246310005', '3782 8224 6310 005'],
    ['1'.repeat(25), '1111 1111 1111 1111 111'],
  ])
    assert.equal(formatCardNumber(typed), shown, typed);
});

test('the card field accepts the same 13-19 digits as the API', () => {
  const accepted = new RegExp(`^(?:${cardNumberPattern})$`);
  for (let length = 1; length <= 19; length += 1)
    assert.equal(
      accepted.test(formatCardNumber('4'.repeat(length))),
      length >= 13,
      `${length} digits`,
    );
});

test('the expiry slash follows the month and can be deleted', () => {
  for (const [typed, shown] of [
    ['', ''],
    ['1', '1'],
    ['12', '12/'],
    ['12/3', '12/3'],
    ['1230', '12/30'],
    ['12 / 30', '12/30'],
    ['12/2030', '12/30'],
    ['5', '05/'],
    ['05//', '05/'],
    ['1/', '01/'],
    ['12/301', '12/30'],
  ])
    assert.equal(formatExpiry(typed), shown, typed);
  assert.equal(formatExpiry('12/', true), '12');
  assert.equal(formatExpiry('12', true), '12');
  assert.equal(formatExpiry('5', true), '5');
});

test('editing the month keeps the year behind the slash', () => {
  // 05/30 with one or both month digits deleted
  assert.equal(formatExpiry('5/30', true), '5/30');
  assert.equal(formatExpiry('0/30', true), '0/30');
  assert.equal(formatExpiry('/30', true), '/30');
  // typing a new month in front of the year
  assert.equal(formatExpiry('1/30'), '1/30');
  assert.equal(formatExpiry('12/30'), '12/30');
  assert.equal(formatExpiry('7/30'), '07/30');
  assert.equal(formatExpiry('105/30'), '10/30');
});

test('the cursor stays behind the same digits after formatting', () => {
  assert.equal(cursorAfterDigits('4242 4242', 2, true), 2);
  assert.equal(cursorAfterDigits('4242 4242', 4, true), 5);
  assert.equal(cursorAfterDigits('4242 4242', 4, false), 4);
  assert.equal(cursorAfterDigits('4242', 9, true), 4);
  assert.equal(cursorAfterDigits('/30', 0, true), 0);
  assert.equal(cursorAfterDigits('1/30', 1, true), 1);
  assert.equal(cursorAfterDigits('12/30', 2, true), 3);
});

// Presses keys in a text field the way a browser does; "|" is the cursor.
function press(format, start, keys) {
  const field = {
    value: '',
    selectionStart: 0,
    setSelectionRange(position) {
      this.selectionStart = position;
    },
  };
  const change = formatInput(format);
  const edit = (from, to, text, inputType) => {
    field.value = field.value.slice(0, from) + text + field.value.slice(to);
    field.selectionStart = from + text.length;
    change({ target: field, nativeEvent: { inputType } });
  };
  edit(0, 0, start.replace('|', ''), 'insertFromPaste');
  field.selectionStart = start.indexOf('|');
  for (const key of keys) {
    const at = field.selectionStart;
    if (key === 'Right') field.selectionStart += 1;
    else if (key === 'Delete') {
      if (at < field.value.length) edit(at, at + 1, '', 'deleteContentForward');
    } else if (key === 'Backspace') {
      if (at > 0) edit(at - 1, at, '', 'deleteContentBackward');
    } else edit(at, at, key, 'insertText');
  }
  const at = field.selectionStart;
  return `${field.value.slice(0, at)}|${field.value.slice(at)}`;
}

test('deleting the expiry slash never moves the year into the month', () => {
  for (const [start, keys, shown] of [
    ['|05/30', ['Delete', 'Right', 'Delete'], '5/|30'],
    ['|05/30', ['Delete', 'Delete', 'Delete'], '/|30'],
    ['05/|30', ['Backspace', 'Backspace', 'Backspace'], '|/30'],
    ['05|/30', ['Delete', 'Delete'], '05/|0'],
    ['|05/30', ['Delete', 'Delete', '1', '2'], '12/|30'],
    ['|05/30', Array(5).fill('Delete'), '|'],
    ['05/30|', Array(5).fill('Backspace'), '|'],
  ])
    assert.equal(press(formatExpiry, start, keys), shown, keys.join());
  assert.equal(
    press(formatCardNumber, '4242 |4242', ['Backspace']),
    '4242| 4242',
  );
});
