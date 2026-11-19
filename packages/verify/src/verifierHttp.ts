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
  verificationAuditRecord?: { anchorTransactionHash?: string };
  verificationRequest?: { context?: { string?: string } | string };
}

export function createVerifierHttp(opts: VerifierHttpOptions): VerifierAdapter {
  const f = opts.fetchImpl ?? fetch;
  return {
    async verify(presentation, expectedChallenge): Promise<ProofResult> {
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
      const ctx = json.verificationRequest?.context;
      const echoed = typeof ctx === 'string' ? ctx : ctx?.string;
      const valid = json.result === 'verified';
      return {
        valid,
        // The age statement is part of the verified request; a verified result means it held.
        ageOk: valid,
        challenge: echoed ?? '',
        anchorTransactionHash: json.verificationAuditRecord?.anchorTransactionHash,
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
        ],
      },
    ],
  };
}
