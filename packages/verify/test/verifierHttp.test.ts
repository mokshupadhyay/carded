import { describe, expect, it } from 'vitest';
import { buildCreateRequest, createVerifierHttp, dobUpperBound } from '../src/verifierHttp.js';

const fake = (json: unknown, ok = true): typeof fetch =>
  (async () => ({ ok, json: async () => json })) as unknown as typeof fetch;

describe('verifierHttp', () => {
  it('computes the dob upper bound for 18 years', () => {
    expect(dobUpperBound(18, new Date('2026-11-19T10:00:00Z'))).toBe('20081119');
  });

  it('puts the order challenge in contextString', () => {
    const r = buildCreateRequest({
      connectionId: 'c', resourceId: 'r', challenge: 'abc', merchantId: 'm',
      issuers: ['did:ccd:testnet:idp:0'], minAgeYears: 18, now: new Date('2026-11-19T00:00:00Z'),
    });
    expect(r.contextString).toBe('abc');
    expect((r.requestedClaims[0]!.statements[0] as { upper: string }).upper).toBe('20081119');
  });

  const NOW = () => new Date('2026-11-19T10:00:00Z');
  const ageStmt = { type: 'AttributeInRange', attributeTag: 'dob', lower: '18000101', upper: '20081119' };
  const countryStmt = (set: string[]) => ({ type: 'AttributeInSet', attributeTag: 'countryOfResidence', set });
  // Shape copied from a real Verifier Service answer on testnet (9 Dec 2026).
  const verified = (statements: unknown[], ctx = 'abc') => ({
    result: 'verified',
    verificationAuditRecord: { anchorTransactionHash: 'tx1' },
    verificationRequest: {
      type: 'ConcordiumVerificationRequestV1',
      context: { type: 'ConcordiumUnfilledContextInformationV1', given: [{ label: 'Nonce', context: 'n' }, { label: 'ContextString', context: ctx }], requested: ['BlockHash'] },
      subjectClaims: [{ type: 'identity', statements, issuers: ['did:ccd:testnet:idp:0'], source: ['identityCredential'] }],
    },
  });
  const adapter = (json: unknown, requiredCountry?: string) =>
    createVerifierHttp({ baseUrl: 'http://x', minAgeYears: 18, requiredCountry, now: NOW, fetchImpl: fake(json) });

  it('maps a verified result whose request really asked for the age bound', async () => {
    expect(await adapter(verified([ageStmt])).verify({}, 'abc')).toEqual({ valid: true, ageOk: true, challenge: 'abc', anchorTransactionHash: 'tx1' });
  });

  it('does not call a verified proof "over 18" when the verified request had a weaker age bound', async () => {
    const weak = { ...ageStmt, upper: '20300101' }; // anyone born before 2030 passes, including children
    const r = await adapter(verified([weak])).verify({}, 'abc');
    expect(r.valid).toBe(true);
    expect(r.ageOk).toBe(false);
  });

  it('still reads the older guessed shape (context.string, requestedClaims)', async () => {
    const legacy = { result: 'verified', verificationRequest: { context: { string: 'abc' }, requestedClaims: [{ statements: [ageStmt] }] } };
    expect(await adapter(legacy).verify({}, 'abc')).toMatchObject({ valid: true, ageOk: true, challenge: 'abc' });
  });

  it('reads the challenge from the ContextString entry, not from the Verifier Service\'s own Nonce entry', async () => {
    const r = await adapter(verified([ageStmt], 'our-challenge')).verify({}, 'our-challenge');
    expect(r.challenge).toBe('our-challenge');
  });

  it('does not call a verified proof "over 18" when the echoed request has no statements at all', async () => {
    expect((await adapter(verified([])).verify({}, 'abc')).ageOk).toBe(false);
    expect((await adapter({ result: 'verified', verificationRequest: { context: { string: 'abc' } } }).verify({}, 'abc')).ageOk).toBe(false);
  });

  it('accepts a stricter age bound than required', async () => {
    expect((await adapter(verified([{ ...ageStmt, upper: '19900101' }])).verify({}, 'abc')).ageOk).toBe(true);
  });

  it('reports the country only when the verified request asked for exactly that country', async () => {
    expect((await adapter(verified([ageStmt, countryStmt(['GB'])]), 'GB').verify({}, 'abc')).residency).toBe('GB');
    expect((await adapter(verified([ageStmt, countryStmt(['GB', 'FR'])]), 'GB').verify({}, 'abc')).residency).toBeUndefined();
    expect((await adapter(verified([ageStmt]), 'GB').verify({}, 'abc')).residency).toBeUndefined();
    expect((await adapter(verified([ageStmt, countryStmt(['GB'])])).verify({}, 'abc')).residency).toBeUndefined(); // no country required
  });

  it('adds the country statement to the request it creates, only when a country is required', () => {
    const base = { connectionId: 'c', resourceId: 'r', challenge: 'abc', merchantId: 'm', issuers: ['did:ccd:testnet:idp:0'], minAgeYears: 18, now: new Date('2026-11-19T00:00:00Z') };
    expect(buildCreateRequest(base).requestedClaims[0]!.statements).toHaveLength(1);
    const st = buildCreateRequest({ ...base, country: 'GB' }).requestedClaims[0]!.statements;
    expect(st).toHaveLength(2);
    expect(st[1]).toEqual({ type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: ['GB'] });
  });

  it('treats failed and HTTP errors as invalid', async () => {
    const a = createVerifierHttp({ baseUrl: 'http://x', minAgeYears: 18, fetchImpl: fake({ result: 'failed' }) });
    expect((await a.verify({}, 'abc')).valid).toBe(false);
    const b = createVerifierHttp({ baseUrl: 'http://x', minAgeYears: 18, fetchImpl: fake({}, false) });
    expect((await b.verify({}, 'abc')).valid).toBe(false);
  });

  // REAL: trimmed from the Verifier Service's answer to a proof made by a Concordium browser wallet (testnet, 9 Dec 2026).
  const REAL = {
    result: 'verified',
    anchorTransactionHash: 'c57ffa8105404e72ceae4165bb257d966e48e5d829a113b0a499aee678c39daf',
    verificationAuditRecord: {
      type: 'ConcordiumVerificationAuditRecord',
      request: {
        context: { given: [{ label: 'Nonce', context: 'be4c' }, { label: 'ContextString', context: 'add215435b9d7087f9d7b6ca574a3792aef09b921119c76b3ae3cf770a219181' }] },
        subjectClaims: [{ type: 'identity', statements: [{ type: 'AttributeInRange', attributeTag: 'dob', lower: '18000101', upper: '20081209' }] }],
      },
    },
  };
  it('REAL: reads the challenge, the age statement and the anchor from the real answer shape', async () => {
    const a = createVerifierHttp({ baseUrl: 'http://v.test', minAgeYears: 18, fetchImpl: (async () => ({ ok: true, status: 200, json: async () => REAL })) as unknown as typeof fetch, now: () => new Date('2026-12-09T05:00:00Z') });
    expect(await a.verify({}, 'add215435b9d7087f9d7b6ca574a3792aef09b921119c76b3ae3cf770a219181')).toEqual({
      valid: true, ageOk: true, challenge: 'add215435b9d7087f9d7b6ca574a3792aef09b921119c76b3ae3cf770a219181',
      anchorTransactionHash: 'c57ffa8105404e72ceae4165bb257d966e48e5d829a113b0a499aee678c39daf',
    });
  });

  it('a missing or non-object proof is refused as invalid without calling the verifier or throwing', async () => {
    let called = false;
    const a = createVerifierHttp({ baseUrl: 'http://v.test', minAgeYears: 18, fetchImpl: (async () => { called = true; return { ok: true, status: 200, json: async () => ({}) }; }) as unknown as typeof fetch });
    for (const bad of [null, undefined, 'x', 5]) expect(await a.verify(bad, 'c')).toEqual({ valid: false, ageOk: false, challenge: '' });
    expect(called).toBe(false);
  });
});
