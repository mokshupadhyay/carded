import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { orderChallenge } from '../src/index.js';

const base = { agentId: 'a', merchantId: 'm', orderHash: 'h', nonce: 'n' };

describe('orderChallenge', () => {
  it('is deterministic', () => {
    expect(orderChallenge(base)).toBe(orderChallenge({ ...base }));
  });
  it('changes when any single field changes (property)', () => {
    const s = fc.string({ minLength: 1, maxLength: 20 });
    fc.assert(
      fc.property(s, s, s, s, s, fc.constantFrom('agentId', 'merchantId', 'orderHash', 'nonce'), (a, m, h, n, other, field) => {
        const i = { agentId: a, merchantId: m, orderHash: h, nonce: n };
        fc.pre(i[field as keyof typeof i] !== other);
        expect(orderChallenge({ ...i, [field]: other })).not.toBe(orderChallenge(i));
      }),
      { numRuns: 100 },
    );
  });
  it('does not confuse field boundaries ("a|bc" vs "ab|c")', () => {
    expect(orderChallenge({ ...base, agentId: 'a', merchantId: 'bc' })).not.toBe(orderChallenge({ ...base, agentId: 'ab', merchantId: 'c' }));
  });
});
