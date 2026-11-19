import { describe, expect, it } from 'vitest';
import { signMandate, verifyOrder } from '../src/index.js';
import { makeWorld, newOwnerKey, order, policy } from './helpers.js';

const code = (d: Awaited<ReturnType<typeof verifyOrder>>) => (d.allow ? 'ALLOW' : d.code);

describe('verifyOrder: the happy path', () => {
  it('accepts a verified agent with a valid mandate and a bound proof, and returns the anchor hash', async () => {
    const w = makeWorld();
    const d = await verifyOrder(order, w.evidence, policy, w.deps);
    expect(d.allow).toBe(true);
    if (d.allow) expect(d.anchorTransactionHash).toBe('abc123');
  });
});

describe('verifyOrder: the four demo refusals', () => {
  it('refuses an unverified agent', async () => {
    const w = makeWorld({ registry: { badgeVerified: false } });
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('AGENT_NOT_VERIFIED');
  });
  it('refuses an under-age owner', async () => {
    const w = makeWorld({ proof: { ageOk: false } });
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('PROOF_UNDERAGE');
  });
  it('refuses a replayed proof (same nonce used twice)', async () => {
    const w = makeWorld();
    expect((await verifyOrder(order, w.evidence, policy, w.deps)).allow).toBe(true);
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('PROOF_REPLAYED');
  });
  it('refuses an order over the mandate limit', async () => {
    const w = makeWorld({ mandate: { maxPerOrder: 4499n } });
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('OVER_LIMIT');
  });
});

describe('verifyOrder: binding and mandate checks', () => {
  it('refuses a proof bound to a different order (challenge mismatch)', async () => {
    const w = makeWorld({ proof: { challenge: 'someone-elses-challenge' } });
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('PROOF_CHALLENGE_MISMATCH');
  });
  it('refuses a proof for a different basket even with the same nonce', async () => {
    const w = makeWorld();
    const other = { ...order, orderHash: 'a-different-basket' };
    expect(code(await verifyOrder(other, w.evidence, policy, w.deps))).toBe('PROOF_CHALLENGE_MISMATCH');
  });
  it('refuses a mandate signed by someone other than the registered owner', async () => {
    const w = makeWorld();
    const mallory = newOwnerKey();
    const forged = signMandate({ ...w.signedMandate.mandate, ownerPublicKey: mallory.pub }, mallory.sec);
    expect(code(await verifyOrder(order, { ...w.evidence, signedMandate: forged }, policy, w.deps))).toBe('MANDATE_BAD_SIGNATURE');
  });
  it('refuses a mandate whose contents were altered after signing', async () => {
    const w = makeWorld();
    const tampered = { ...w.signedMandate, mandate: { ...w.signedMandate.mandate, maxPerOrder: 999_999n } };
    expect(code(await verifyOrder(order, { ...w.evidence, signedMandate: tampered }, policy, w.deps))).toBe('MANDATE_BAD_SIGNATURE');
  });
  it('refuses a mandate issued to another agent', async () => {
    const w = makeWorld();
    expect(code(await verifyOrder(order, { ...w.evidence, agentId: 'did:ccd:agent:2' }, policy, w.deps))).toBe('MANDATE_NOT_FOR_AGENT');
  });
  it('refuses an expired mandate', async () => {
    const w = makeWorld({ mandate: { expiresAt: 1_799_999_000 } });
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('MANDATE_EXPIRED');
  });
  it('refuses a category the owner did not allow', async () => {
    const w = makeWorld({ mandate: { categories: ['books'] } });
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('MANDATE_CATEGORY_NOT_ALLOWED');
  });
  it('refuses a missing mandate and an unregistered agent', async () => {
    const w = makeWorld();
    const { signedMandate: _drop, ...noMandate } = w.evidence;
    expect(code(await verifyOrder(order, noMandate, policy, w.deps))).toBe('MANDATE_MISSING');
    const u = makeWorld({ registry: { registered: false } });
    expect(code(await verifyOrder(order, u.evidence, policy, u.deps))).toBe('AGENT_NOT_REGISTERED');
  });
  it('refuses a wrong residency', async () => {
    const w = makeWorld({ proof: { residency: 'FR' } });
    expect(code(await verifyOrder(order, w.evidence, policy, w.deps))).toBe('PROOF_WRONG_RESIDENCY');
  });
  it('does not burn the nonce on a refused order', async () => {
    const w = makeWorld({ proof: { ageOk: false } });
    await verifyOrder(order, w.evidence, policy, w.deps);
    expect(w.deps.nonces.spend(w.evidence.nonce)).toBe(true);
  });
});
