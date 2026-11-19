import { orderChallenge } from './challenge.js';
import { mandateSignatureValid } from './mandate.js';
import type { NonceStore } from './nonceStore.js';
import type { Decision, Evidence, Order, Policy, RefusalCode, RegistryAdapter, VerifierAdapter } from './types.js';

export interface Deps {
  registry: RegistryAdapter;
  verifier: VerifierAdapter;
  nonces: NonceStore;
  /** Unix seconds. Injected so tests control time. */
  now: () => number;
}

const refuse = (code: RefusalCode, detail: string): Decision => ({ allow: false, code, detail });

/**
 * carded.verify: decide whether a merchant should accept this agent's order.
 * Cheap checks run first; the nonce is spent last so a refused order never burns a nonce.
 * Details never include personal data: the merchant learns "verified adult, resident of X" and nothing else.
 */
export async function verifyOrder(order: Order, evidence: Evidence, policy: Policy, deps: Deps): Promise<Decision> {
  if (order.merchantId !== policy.merchantId) return refuse('MANDATE_MERCHANT_NOT_ALLOWED', 'order is for another merchant');

  // 1. The agent must be in the registry and carry the badge.
  const reg = await deps.registry.lookup(evidence.agentId);
  if (!reg.registered) return refuse('AGENT_NOT_REGISTERED', 'agent is not in the registry');
  if (!reg.badgeVerified) return refuse('AGENT_NOT_VERIFIED', 'agent has no Verified by Concordium badge');

  // 2. The owner's mandate must be present, signed by the registered owner, and cover this order.
  const sm = evidence.signedMandate;
  if (!sm) return refuse('MANDATE_MISSING', 'no owner mandate');
  if (sm.mandate.agentId !== evidence.agentId) return refuse('MANDATE_NOT_FOR_AGENT', 'mandate is for another agent');
  if (!mandateSignatureValid(sm) || (reg.ownerPublicKey && reg.ownerPublicKey.toLowerCase() !== sm.mandate.ownerPublicKey.toLowerCase())) {
    return refuse('MANDATE_BAD_SIGNATURE', 'mandate is not signed by the registered owner');
  }
  const t = deps.now();
  if (t < sm.mandate.notBefore || t > sm.mandate.expiresAt) return refuse('MANDATE_EXPIRED', 'mandate is outside its validity window');
  if (!sm.mandate.merchants.includes(order.merchantId)) return refuse('MANDATE_MERCHANT_NOT_ALLOWED', 'merchant is not on the mandate');
  if (!sm.mandate.categories.includes(order.category)) return refuse('MANDATE_CATEGORY_NOT_ALLOWED', 'category is not on the mandate');
  if (order.amount > sm.mandate.maxPerOrder) return refuse('OVER_LIMIT', 'order exceeds the mandate limit');

  // 3. The zero-knowledge proof must be valid and bound to exactly this agent, merchant, basket and nonce.
  const challenge = orderChallenge({ agentId: evidence.agentId, merchantId: order.merchantId, orderHash: order.orderHash, nonce: evidence.nonce });
  const proof = await deps.verifier.verify(evidence.presentation, challenge);
  if (!proof.valid) return refuse('PROOF_INVALID', 'proof did not verify');
  if (proof.challenge !== challenge) return refuse('PROOF_CHALLENGE_MISMATCH', 'proof is bound to a different order or agent');
  if (!proof.ageOk) return refuse('PROOF_UNDERAGE', 'owner is below the required age');
  if (policy.requiredCountry && proof.residency !== policy.requiredCountry) return refuse('PROOF_WRONG_RESIDENCY', 'owner is not a resident of the required country');

  // 4. Spend the nonce last; a second use of the same proof is a replay.
  if (!deps.nonces.spend(evidence.nonce)) return refuse('PROOF_REPLAYED', 'this proof was already used');

  return { allow: true, challenge, ...(proof.anchorTransactionHash ? { anchorTransactionHash: proof.anchorTransactionHash } : {}) };
}
