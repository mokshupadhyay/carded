import type { ProofResult, VerifierAdapter } from './types.js';

/**
 * HTTP adapter over the Concordium Verifier Service (docker `credential-verification-service`).
 *
 * Shapes follow the Verify and Access tutorial. The service has no separate nonce field in the
 * documented request, so the order challenge travels in `contextString` and is compared on the way
 * back. ASSUMPTION to confirm on testnet: the verifier echoes `contextString` in the verification
 * request / audit record. Until confirmed, `challenge` falls back to what we sent, so the policy's
 * mismatch check only protects once the echo is confirmed.
 */
export interface VerifierHttpOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Minimum age in years, converted to a dob upper bound. */
  minAgeYears: number;
  /** If set, a verified proof must also show the owner's country of residence is exactly this (ISO code). */
  requiredCountry?: string;
  now?: () => Date;
}

export function dobUpperBound(minAgeYears: number, now: Date): string {
  const y = now.getUTCFullYear() - minAgeYears;
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

interface VerifyResponse {
  result?: string;
  /** Real answer (testnet, 9 Dec 2026): the request that was verified is `verificationAuditRecord.request` and the anchor is top-level. */
  anchorTransactionHash?: string;
  verificationAuditRecord?: { anchorTransactionHash?: string; request?: VerificationRequestShape };
  verificationRequest?: VerificationRequestShape;
}

/** The shape the real Verifier Service returns (seen on testnet, 9 Dec 2026): the challenge is the `ContextString` entry
 *  of `context.given`, and the statements are under `subjectClaims`. Older guesses (`context.string`, `requestedClaims`) are still read. */
interface VerificationRequestShape {
  context?: { string?: string; given?: { label?: string; context?: string }[] } | string;
  subjectClaims?: unknown;
  requestedClaims?: unknown;
}

export function echoedChallenge(req: VerificationRequestShape | undefined): string | undefined {
  const ctx = req?.context;
  if (typeof ctx === 'string') return ctx;
  const fromGiven = Array.isArray(ctx?.given) ? ctx!.given!.find((g) => g?.label === 'ContextString')?.context : undefined;
  return fromGiven ?? ctx?.string;
}

interface Stmt { type?: string; attributeTag?: string; upper?: string; set?: unknown }

function statementsOf(req: { subjectClaims?: unknown; requestedClaims?: unknown } | undefined): Stmt[] {
  const raw = req?.subjectClaims ?? req?.requestedClaims;
  const claims = Array.isArray(raw) ? (raw as { statements?: unknown }[]) : [];
  return claims.flatMap((c) => (Array.isArray(c?.statements) ? (c.statements as Stmt[]) : []));
}

/**
 * "Verified" only means the presentation satisfies the request it was checked against. The request comes from the
 * client, so a weaker request would still verify. This checks the request that was verified really asked for what the
 * merchant requires: born on or before the age bound, and (if required) a country set of exactly the required country.
 */
export function requestAsksFor(req: { subjectClaims?: unknown; requestedClaims?: unknown } | undefined, minAgeYears: number, now: Date, country?: string): { age: boolean; country: boolean } {
  const st = statementsOf(req);
  const bound = dobUpperBound(minAgeYears, now);
  const age = st.some((x) => x?.type === 'AttributeInRange' && x.attributeTag === 'dob' && typeof x.upper === 'string' && /^\d{8}$/.test(x.upper) && x.upper <= bound);
  const ctry = !!country && st.some((x) => x?.type === 'AttributeInSet' && x.attributeTag === 'countryOfResidence' && Array.isArray(x.set) && x.set.length === 1 && x.set[0] === country);
  return { age, country: ctry };
}

export function createVerifierHttp(opts: VerifierHttpOptions): VerifierAdapter {
  const f = opts.fetchImpl ?? fetch;
  return {
    async verify(presentation, expectedChallenge): Promise<ProofResult> {
      // A missing or malformed proof is a refusal, not a crash (seen live: null made the adapter throw and the merchant answer a vague 400).
      if (presentation === null || typeof presentation !== 'object') return { valid: false, ageOk: false, challenge: '' };
      const body = presentation as {
        auditRecordId?: string;
        presentation?: unknown;
        verificationRequest?: unknown;
      };
      const res = await f(`${opts.baseUrl}/verifiable-presentations/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          auditRecordId: body.auditRecordId,
          presentation: body.presentation,
          verificationRequest: body.verificationRequest,
        }),
      });
      if (!res.ok) return { valid: false, ageOk: false, challenge: '' };
      const json = (await res.json()) as VerifyResponse;
      const verified = json.verificationRequest ?? json.verificationAuditRecord?.request;
      const echoed = echoedChallenge(verified);
      const valid = json.result === 'verified';
      const asked = requestAsksFor(verified, opts.minAgeYears, (opts.now ?? (() => new Date()))(), opts.requiredCountry);
      return {
        valid,
        // Verified AND the verified request really contained our age statement (see requestAsksFor).
        ageOk: valid && asked.age,
        ...(valid && asked.country ? { residency: opts.requiredCountry } : {}),
        challenge: echoed ?? '',
        anchorTransactionHash: json.anchorTransactionHash ?? json.verificationAuditRecord?.anchorTransactionHash,
      };
    },
  };
}

export function buildCreateRequest(args: {
  connectionId: string;
  resourceId: string;
  challenge: string;
  merchantId: string;
  issuers: string[];
  minAgeYears: number;
  /** ISO country the owner must live in; adds a zero-knowledge "country is in this set" statement. */
  country?: string;
  now?: Date;
}) {
  return {
    connectionId: args.connectionId,
    resourceId: args.resourceId,
    contextString: args.challenge,
    public_info: { merchant: args.merchantId },
    requestedClaims: [
      {
        type: 'identity',
        source: ['identityCredential'],
        issuers: args.issuers,
        statements: [
          {
            type: 'AttributeInRange',
            attributeTag: 'dob',
            lower: '18000101',
            upper: dobUpperBound(args.minAgeYears, args.now ?? new Date()),
          },
          ...(args.country ? [{ type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: [args.country] }] : []),
        ],
      },
    ],
  };
}
