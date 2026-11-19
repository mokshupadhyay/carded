/** Why a purchase was refused. Stable codes so merchants and the demo can show them. */
export type RefusalCode =
  | 'AGENT_NOT_REGISTERED'
  | 'AGENT_NOT_VERIFIED'
  | 'MANDATE_MISSING'
  | 'MANDATE_BAD_SIGNATURE'
  | 'MANDATE_NOT_FOR_AGENT'
  | 'MANDATE_EXPIRED'
  | 'MANDATE_MERCHANT_NOT_ALLOWED'
  | 'MANDATE_CATEGORY_NOT_ALLOWED'
  | 'OVER_LIMIT'
  | 'PROOF_INVALID'
  | 'PROOF_UNDERAGE'
  | 'PROOF_WRONG_RESIDENCY'
  | 'PROOF_CHALLENGE_MISMATCH'
  | 'PROOF_REPLAYED';

/** A purchase an agent wants to make. Amounts are bigint minor units (never floats). */
export interface Order {
  merchantId: string;
  orderId: string;
  category: string;
  amount: bigint;
  /** Opaque hash of the line items, so the proof is tied to exactly this basket. */
  orderHash: string;
}

/** What the owner authorises the agent to do. Signed with the owner's account key (ed25519). */
export interface Mandate {
  agentId: string;
  /** Hex ed25519 public key of the owner's Concordium account. */
  ownerPublicKey: string;
  maxPerOrder: bigint;
  categories: string[];
  merchants: string[];
  notBefore: number; // unix seconds
  expiresAt: number; // unix seconds
}

export interface SignedMandate {
  mandate: Mandate;
  signatureHex: string;
}

/** Registry lookup result (adapter over the Concordium Agent Registry / MCP). */
export interface RegistryRecord {
  registered: boolean;
  /** Verified by Concordium badge: a verified human stands behind the agent. */
  badgeVerified: boolean;
  /** Hex ed25519 public key of the owner account that registered the agent. */
  ownerPublicKey?: string;
}

export interface RegistryAdapter {
  lookup(agentId: string): Promise<RegistryRecord>;
}

/** Result of checking a Concordium presentation (adapter over the Verifier Service). */
export interface ProofResult {
  valid: boolean;
  /** Owner is at least the required age. */
  ageOk: boolean;
  /** ISO country code of residency, when the proof reveals it. */
  residency?: string;
  /** The challenge the presentation was bound to. */
  challenge: string;
  /** Transaction hash of the audit anchor on Concordium, when present. */
  anchorTransactionHash?: string;
}

export interface VerifierAdapter {
  verify(presentation: unknown, expectedChallenge: string): Promise<ProofResult>;
}

export interface Policy {
  requiredCountry?: string; // e.g. 'GB'
  merchantId: string;
}

export interface Evidence {
  agentId: string;
  nonce: string;
  presentation: unknown;
  signedMandate?: SignedMandate;
}

export type Decision =
  | { allow: true; anchorTransactionHash?: string; challenge: string }
  | { allow: false; code: RefusalCode; detail: string };
