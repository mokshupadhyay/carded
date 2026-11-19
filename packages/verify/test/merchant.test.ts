import { describe, expect, it } from 'vitest';
import { handleOrder, type AuditEntry } from '../src/merchant.js';
import { makeWorld, order, policy } from './helpers.js';

function wire(w: ReturnType<typeof makeWorld>) {
  const m = w.signedMandate.mandate;
  return {
    order: { orderId: order.orderId, category: order.category, amount: order.amount.toString(), orderHash: order.orderHash },
    agentId: w.agentId, nonce: w.evidence.nonce, presentation: {},
    signedMandate: { mandate: { ...m, maxPerOrder: m.maxPerOrder.toString() }, signatureHex: w.signedMandate.signatureHex },
  };
}

describe('merchant handler', () => {
  it('allows a valid order and logs it, then refuses the replay', async () => {
    const w = makeWorld(); const audit: AuditEntry[] = [];
    const ok = await handleOrder(wire(w), { policy, deps: w.deps, audit });
    expect(ok.status).toBe(200);
    const again = await handleOrder(wire(w), { policy, deps: w.deps, audit });
    expect(again.status).toBe(403);
    expect((again.body as { code: string }).code).toBe('PROOF_REPLAYED');
    expect(audit).toHaveLength(2);
  });

  it('refuses an over-limit order', async () => {
    const w = makeWorld({ mandate: { maxPerOrder: 100n } });
    const r = await handleOrder(wire(w), { policy, deps: w.deps });
    expect((r.body as { code: string }).code).toBe('OVER_LIMIT');
  });

  it('rejects malformed amounts and missing fields', async () => {
    const w = makeWorld(); const bodyW = wire(w);
    expect((await handleOrder({ ...bodyW, order: { ...bodyW.order, amount: '45.5' } }, { policy, deps: w.deps })).status).toBe(400);
    expect((await handleOrder({}, { policy, deps: w.deps })).status).toBe(400);
  });
});
