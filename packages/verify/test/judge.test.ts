import { describe, expect, it } from 'vitest';
import { ATTACKS, holes, passed, renderJudge, runJudge, type FetchLike } from '../src/judge.js';
import { handleOrder, type MerchantOptions } from '../src/merchant.js';
import { MemoryNonceStore } from '../src/nonceStore.js';
import { makeWorld, order, policy } from './helpers.js';

// The proof in these tests is SIMULATED (the helpers return a fixed result). What is tested is Judge Mode's own logic:
// does it tell a merchant that refuses every attack from one that does not.

function wire(w: ReturnType<typeof makeWorld>) {
  const m = w.signedMandate.mandate;
  return {
    order: { orderId: order.orderId, category: order.category, amount: order.amount.toString(), orderHash: order.orderHash },
    agentId: w.agentId, nonce: w.evidence.nonce, presentation: { simulated: true },
    signedMandate: { mandate: { ...m, maxPerOrder: m.maxPerOrder.toString() }, signatureHex: w.signedMandate.signatureHex },
  };
}

// A simulated verifier that, like the real one, refuses a missing presentation.
function merchant(w: ReturnType<typeof makeWorld>, patch: Partial<MerchantOptions['deps']> = {}): FetchLike {
  const real = w.deps.verifier;
  const deps = { ...w.deps, verifier: { verify: async (p: unknown, c: string) => (p ? real.verify(p, c) : { valid: false, ageOk: false, challenge: '' }) }, ...patch };
  return async (_url, init) => {
    const r = await handleOrder(JSON.parse(init.body), { policy, deps });
    return { status: r.status, text: async () => JSON.stringify(r.body) };
  };
}

describe('judge mode', () => {
  it('shows every attack refused, for the right reason, by a correct merchant', async () => {
    const w = makeWorld();
    const report = await runJudge('http://merchant.test/orders', wire(w), merchant(w));
    expect(report.baseline.accepted).toBe(true);
    expect(report.results).toHaveLength(ATTACKS.length);
    expect(report.results.filter((r) => r.verdict !== 'refused-correctly')).toEqual([]);
    expect(passed(report)).toBe(ATTACKS.length);
    expect(holes(report)).toBe(0);
    const replay = report.results.find((r) => r.id === 'replay')!;
    expect(replay.code).toBe('PROOF_REPLAYED');
    expect(report.results.find((r) => r.id === 'tampered-mandate')!.code).toBe('MANDATE_BAD_SIGNATURE');
    expect(report.results.find((r) => r.id === 'over-limit')!.code).toBe('OVER_LIMIT');
  });

  it('catches a merchant that forgets to stop replays', async () => {
    const w = makeWorld();
    const leaky = { spend: () => true } as unknown as MemoryNonceStore;
    const report = await runJudge('http://merchant.test/orders', wire(w), merchant(w, { nonces: leaky }));
    expect(holes(report)).toBe(1);
    expect(report.results.find((r) => r.verdict === 'ACCEPTED')!.id).toBe('replay');
    expect(renderJudge(report)).toContain('1 ACCEPTED: fix these first');
  });

  it('catches a merchant that accepts everything', async () => {
    const acceptAll: FetchLike = async () => ({ status: 200, text: async () => JSON.stringify({ allow: true }) });
    const report = await runJudge('http://merchant.test/orders', wire(makeWorld()), acceptAll);
    expect(holes(report)).toBe(ATTACKS.length);
    expect(passed(report)).toBe(0);
  });

  it('flags a refusal for the wrong reason instead of calling it a pass', async () => {
    const w = makeWorld();
    const wrongReason: FetchLike = async (_u, init) => {
      const body = JSON.parse(init.body);
      const first = body.nonce === w.evidence.nonce && body.order.amount === '4500' && body.signedMandate && body.presentation && !body.__seen;
      return first && !(wrongReason as any).used ? ((wrongReason as any).used = true, { status: 200, text: async () => JSON.stringify({ allow: true }) }) : { status: 403, text: async () => JSON.stringify({ allow: false, code: 'OVER_LIMIT', detail: 'x' }) };
    };
    const report = await runJudge('http://merchant.test/orders', wire(w), wrongReason);
    expect(report.results.find((r) => r.id === 'replay')!.verdict).toBe('refused-wrong-reason');
    expect(report.results.find((r) => r.id === 'over-limit')!.verdict).toBe('refused-correctly');
  });

  it('runs no attack when the baseline itself is refused, and says why', async () => {
    const w = makeWorld({ registry: { badgeVerified: false } });
    const report = await runJudge('http://merchant.test/orders', wire(w), merchant(w));
    expect(report.baseline.accepted).toBe(false);
    expect(report.baseline.detail).toContain('AGENT_NOT_VERIFIED');
    expect(report.results).toEqual([]);
  });

  it('reports an unreachable merchant as an error, never as a pass', async () => {
    const down: FetchLike = async () => { throw new Error('connect'); };
    const report = await runJudge('http://merchant.test/orders', wire(makeWorld()), down);
    expect(report.baseline.accepted).toBe(false);
    expect(report.baseline.detail).toBe('could not connect');
  });

  it('always lists what it cannot test, and never counts it as passed', async () => {
    const w = makeWorld();
    const text = renderJudge(await runJudge('http://merchant.test/orders', wire(w), merchant(w)));
    for (const w2 of ['under-age owner', 'wrong residency', 'expired mandate']) expect(text).toContain(w2);
    expect(text).toContain('9 of 9 attacks refused for the right reason');
  });
});
