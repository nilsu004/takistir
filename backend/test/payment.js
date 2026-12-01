import { randomUUID } from 'node:crypto';

// SCRUM-58: test cards for the mock bank. Every order request needs payment
// details; each call gives a new attempt key unless one is passed.
export const APPROVED_CARD = '4242 4242 4242 4242';
export const DECLINED_CARD = '4000 0000 0000 0002';

export function card(overrides = {}) {
  return {
    key: randomUUID(),
    cardholder: 'Deniz Yılmaz',
    number: APPROVED_CARD,
    expiry: '12/40',
    cvc: '123',
    ...overrides,
  };
}
