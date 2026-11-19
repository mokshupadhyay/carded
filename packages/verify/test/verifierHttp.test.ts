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
    expect(r.requestedClaims[0]!.statements[0]!.upper).toBe('20081119');
  });

  it('maps a verified result and echoed challenge', async () => {
    const v = createVerifierHttp({ baseUrl: 'http://x', minAgeYears: 18, fetchImpl: fake({
      result: 'verified',
      verificationAuditRecord: { anchorTransactionHash: 'tx1' },
      verificationRequest: { context: { string: 'abc' } },
    }) });
    expect(await v.verify({}, 'abc')).toEqual({ valid: true, ageOk: true, challenge: 'abc', anchorTransactionHash: 'tx1' });
  });

  it('treats failed and HTTP errors as invalid', async () => {
    const a = createVerifierHttp({ baseUrl: 'http://x', minAgeYears: 18, fetchImpl: fake({ result: 'failed' }) });
    expect((await a.verify({}, 'abc')).valid).toBe(false);
    const b = createVerifierHttp({ baseUrl: 'http://x', minAgeYears: 18, fetchImpl: fake({}, false) });
    expect((await b.verify({}, 'abc')).valid).toBe(false);
  });
});
