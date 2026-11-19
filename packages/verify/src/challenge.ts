import { createHash } from 'node:crypto';

export interface ChallengeInput {
  agentId: string;
  merchantId: string;
  orderHash: string;
  nonce: string;
}

/**
 * The challenge a Concordium presentation must be bound to. It commits to the agent, the merchant,
 * the exact basket and a one-time nonce, so a proof made for one purchase cannot be reused for
 * another agent, merchant or order. Length-prefixed fields avoid ambiguity ("a|bc" vs "ab|c").
 */
export function orderChallenge(input: ChallengeInput): string {
  const h = createHash('sha256');
  h.update('carded:v1');
  for (const part of [input.agentId, input.merchantId, input.orderHash, input.nonce]) {
    const bytes = Buffer.from(part, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(bytes.length);
    h.update(len);
    h.update(bytes);
  }
  return h.digest('hex');
}
