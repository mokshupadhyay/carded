import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENESIS, ReceiptLog, newReceiptSeed, verifyReceipts, type Receipt } from '../src/receipts.js';
import { handleOrder } from '../src/merchant.js';
import { makeWorld, order, policy } from './helpers.js';

const allow = { allow: true as const, challenge: 'c', anchorTransactionHash: 'tx-1' };
const refuse = (code: 'OVER_LIMIT' | 'PROOF_REPLAYED') => ({ allow: false as const, code, detail: 'x' });
const filled = () => {
  const log = new ReceiptLog(newReceiptSeed());
  log.append(100, 'o-1', 'agent-1', allow);
  log.append(101, 'o-2', 'agent-1', refuse('OVER_LIMIT'));
  log.append(102, 'o-3', 'agent-2', refuse('PROOF_REPLAYED'));
  return log;
};

describe('decision receipts', () => {
  it('chains receipts from a known start and verifies with only the public key', () => {
    const log = filled();
    expect(log.receipts[0]!.prevHash).toBe(GENESIS);
    expect(log.receipts[1]!.prevHash).toBe(log.receipts[0]!.hash);
    expect(verifyReceipts(log.receipts, log.publicKey)).toEqual({ ok: true, count: 3, head: log.head.hash });
    expect(log.receipts.map((r) => r.outcome)).toEqual(['allow', 'refuse', 'refuse']);
    expect(log.receipts[1]!.code).toBe('OVER_LIMIT');
  });

  it('contains no personal data: only ids, outcome, code and the anchor hash', () => {
    const keys = Object.keys(filled().receipts[0]!).sort();
    expect(keys).toEqual(['agentId', 'anchorTransactionHash', 'at', 'hash', 'orderId', 'outcome', 'prevHash', 'seq', 'signature']);
  });

  it('detects an edited receipt (a refusal changed to an allow)', () => {
    const log = filled();
    const r = structuredClone(log.receipts) as Receipt[];
    r[1] = { ...r[1]!, outcome: 'allow' };
    const check = verifyReceipts(r, log.publicKey);
    expect(check).toMatchObject({ ok: false, seq: 2 });
  });

  it('detects a removed receipt and a reordered pair', () => {
    const log = filled();
    expect(verifyReceipts([log.receipts[0]!, log.receipts[2]!], log.publicKey)).toMatchObject({ ok: false });
    expect(verifyReceipts([log.receipts[1]!, log.receipts[0]!, log.receipts[2]!], log.publicKey)).toMatchObject({ ok: false });
  });

  it('detects a receipt that was re-hashed and re-linked by someone without the merchant key', () => {
    const log = filled();
    const forger = new ReceiptLog(newReceiptSeed());
    forger.append(100, 'o-1', 'agent-1', allow);
    expect(verifyReceipts(forger.receipts, log.publicKey)).toMatchObject({ ok: false, reason: expect.stringContaining('signature') });
  });

  it('rejects a bad public key without throwing', () => {
    expect(verifyReceipts(filled().receipts, 'zz')).toMatchObject({ ok: false });
  });

  it('continues the same chain after a restart, and refuses a tampered file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'carded-'));
    const file = join(dir, 'receipts.jsonl');
    const seed = newReceiptSeed();
    const a = new ReceiptLog(seed, file);
    a.append(1, 'o-1', 'agent-1', allow);
    a.append(2, 'o-2', 'agent-1', refuse('OVER_LIMIT'));
    const b = new ReceiptLog(seed, file);
    expect(b.head.seq).toBe(2);
    b.append(3, 'o-3', 'agent-1', allow);
    expect(verifyReceipts(new ReceiptLog(seed, file).receipts, b.publicKey)).toMatchObject({ ok: true, count: 3 });
    writeFileSync(file, readFileSync(file, 'utf8').replace('"refuse"', '"allow"'));
    expect(() => new ReceiptLog(seed, file)).toThrow(/does not verify/);
  });

  it('is written by the merchant handler for both outcomes (simulated proof)', async () => {
    const w = makeWorld();
    const receipts = new ReceiptLog(newReceiptSeed());
    const m = w.signedMandate.mandate;
    const wire = {
      order: { orderId: order.orderId, category: order.category, amount: order.amount.toString(), orderHash: order.orderHash },
      agentId: w.agentId, nonce: w.evidence.nonce, presentation: {},
      signedMandate: { mandate: { ...m, maxPerOrder: m.maxPerOrder.toString() }, signatureHex: w.signedMandate.signatureHex },
    };
    await handleOrder(wire, { policy, deps: w.deps, receipts });
    await handleOrder(wire, { policy, deps: w.deps, receipts }); // replay
    expect(receipts.receipts.map((r) => [r.outcome, r.code])).toEqual([['allow', undefined], ['refuse', 'PROOF_REPLAYED']]);
    expect(verifyReceipts(receipts.receipts, receipts.publicKey).ok).toBe(true);
  });
});
