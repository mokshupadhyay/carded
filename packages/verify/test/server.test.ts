import { describe, expect, it } from 'vitest';
import { orderChallenge } from '../src/challenge.js';
import { handleVerificationRequest, type RequestOptions } from '../src/server.js';

// The Verifier Service is simulated here: these tests check what Carded sends it and what it returns, not the service.
const sent: { url: string; body: any }[] = [];
const okFetch = (async (url: string, init: { body: string }) => { sent.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ id: 'req-1' }) }; }) as unknown as typeof fetch;
const opts = (over: Partial<RequestOptions> = {}): RequestOptions => ({
  verifierUrl: 'http://verifier.test', merchantId: 'vault-cellars', issuers: ['did:ccd:testnet:idp:0'], minAgeYears: 18,
  country: 'GB', fetchImpl: okFetch, now: () => new Date('2026-11-19T10:00:00Z'), newNonce: () => 'n-1', ...over,
});
const req = { agentId: 'agent-1', connectionId: 'conn-1', order: { orderId: 'o-1', orderHash: 'basket-1' } };

describe('POST /verification-request', () => {
  it('asks the verifier for a request whose context is the order challenge, with the age and country statements', async () => {
    sent.length = 0;
    const out = await handleVerificationRequest(req, opts());
    const challenge = orderChallenge({ agentId: 'agent-1', merchantId: 'vault-cellars', orderHash: 'basket-1', nonce: 'n-1' });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ nonce: 'n-1', challenge, verificationRequest: { id: 'req-1' } });
    expect(sent[0]!.url).toBe('http://verifier.test/verifiable-presentations/create-verification-request');
    expect(sent[0]!.body.contextString).toBe(challenge);
    expect(sent[0]!.body.resourceId).toBe('o-1');
    const st = sent[0]!.body.requestedClaims[0].statements;
    expect(st[0]).toMatchObject({ type: 'AttributeInRange', attributeTag: 'dob', upper: '20081119' });
    expect(st[1]).toEqual({ type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: ['GB'] });
  });

  it('uses a different nonce, so a different challenge, for every request', async () => {
    let i = 0;
    const o = opts({ newNonce: () => `n-${++i}` });
    const a = (await handleVerificationRequest(req, o)).body as { challenge: string };
    const b = (await handleVerificationRequest(req, o)).body as { challenge: string };
    expect(a.challenge).not.toBe(b.challenge);
  });

  it('rejects a request with missing fields without calling the verifier', async () => {
    sent.length = 0;
    for (const bad of [{}, { ...req, agentId: '' }, { ...req, order: { orderId: 'o' } }, { ...req, connectionId: 5 }]) {
      expect((await handleVerificationRequest(bad, opts())).status).toBe(400);
    }
    expect(sent).toHaveLength(0);
  });

  it('reports 502 when the verifier is down or errors, never a made-up request', async () => {
    const down = (async () => { throw new Error('refused'); }) as unknown as typeof fetch;
    expect((await handleVerificationRequest(req, opts({ fetchImpl: down }))).status).toBe(502);
    const err = (async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch;
    const out = await handleVerificationRequest(req, opts({ fetchImpl: err }));
    expect(out.status).toBe(502);
    expect(JSON.stringify(out.body)).toContain('500');
  });
});

describe('GET /receipts', () => {
  it('serves the signed chain publicly, and it verifies with the published key', async () => {
    const { startServer } = await import('../src/server.js');
    const { ReceiptLog, newReceiptSeed, verifyReceipts } = await import('../src/receipts.js');
    const receipts = new ReceiptLog(newReceiptSeed());
    receipts.append(1, 'o-1', 'agent-1', { allow: false, code: 'OVER_LIMIT', detail: 'x' });
    const server = startServer({ merchant: { policy: { merchantId: 'm' }, deps: {} as never, receipts }, request: opts() as never }, 0);
    await new Promise((r) => server.once('listening', r));
    const { port } = server.address() as { port: number };
    const body = (await (await fetch(`http://127.0.0.1:${port}/receipts`)).json()) as { publicKey: string; receipts: never[] };
    server.close();
    expect(body.receipts).toHaveLength(1);
    expect(verifyReceipts(body.receipts, body.publicKey).ok).toBe(true);
  });
});

describe('demo relay to the Verifier Service', () => {
  it('forwards the wallet answer and returns the verifier answer unchanged (simulated verifier)', async () => {
    const { relayPresentation } = await import('../src/server.js');
    let seen: any;
    const f = (async (_u: string, init: { body: string }) => { seen = JSON.parse(init.body); return { status: 200, text: async () => '{"result":"verified"}' }; }) as unknown as typeof fetch;
    const out = await relayPresentation({ presentation: { p: 1 }, verificationRequest: { r: 1 } }, 'http://v.test', f);
    expect(seen).toMatchObject({ presentation: { p: 1 }, verificationRequest: { r: 1 } });
    expect(out.body).toEqual({ verifierStatus: 200, verifierAnswer: { result: 'verified' } });
  });
  it('refuses an incomplete body and reports an unreachable verifier', async () => {
    const { relayPresentation } = await import('../src/server.js');
    expect((await relayPresentation({}, 'http://v.test')).status).toBe(400);
    const down = (async () => { throw new Error('x'); }) as unknown as typeof fetch;
    expect((await relayPresentation({ presentation: 1, verificationRequest: 1 }, 'http://v.test', down)).status).toBe(502);
  });
});

describe('demo order builder', () => {
  it('signs a mandate bound to this agent and merchant that verifies against the demo owner key', async () => {
    const { buildDemoOrder } = await import('../src/server.js');
    const { ReceiptLog, newReceiptSeed } = await import('../src/receipts.js');
    const { mandateSignatureValid } = await import('../src/mandate.js');
    const seed = newReceiptSeed(); const pub = new ReceiptLog(seed).publicKey;
    const raw = buildDemoOrder({ nonce: 'n-1', agentId: 'agent-1', orderId: 'o-1', presentation: {}, verificationRequest: {} }, { page: '', sdk: '', ownerSeedHex: seed, ownerPublicKey: pub }, 'shop', 1_000_000) as any;
    expect(raw.order).toMatchObject({ orderId: 'o-1', orderHash: 'hash-o-1' });
    const m = raw.signedMandate;
    expect(m.mandate).toMatchObject({ agentId: 'agent-1', merchants: ['shop'], ownerPublicKey: pub, maxPerOrder: '10000' });
    expect(mandateSignatureValid({ mandate: { ...m.mandate, maxPerOrder: BigInt(m.mandate.maxPerOrder) }, signatureHex: m.signatureHex })).toBe(true);
  });
  it('refuses an incomplete body', async () => {
    const { buildDemoOrder } = await import('../src/server.js');
    expect(buildDemoOrder({}, { page: '', sdk: '', ownerSeedHex: '', ownerPublicKey: '' }, 'shop', 1)).toBeUndefined();
  });
});
