import { generateKeyPairSync } from 'node:crypto';
import { MemoryNonceStore, orderChallenge, signMandate, type Deps, type Evidence, type Mandate, type Order, type Policy, type ProofResult, type RegistryRecord } from '../src/index.js';

export function newOwnerKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const sec = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('hex');
  return { pub, sec };
}

export const NOW = 1_800_000_000;
export const policy: Policy = { merchantId: 'vault-cellars', requiredCountry: 'GB' };

export const order: Order = { merchantId: 'vault-cellars', orderId: 'o-1', category: 'alcohol', amount: 4500n, orderHash: 'basket-hash-1' };

export function makeWorld(over: { registry?: Partial<RegistryRecord>; proof?: Partial<ProofResult>; mandate?: Partial<Mandate> } = {}) {
  const owner = newOwnerKey();
  const agentId = 'did:ccd:agent:1';
  const mandate: Mandate = {
    agentId, ownerPublicKey: owner.pub, maxPerOrder: 10_000n, categories: ['alcohol'], merchants: ['vault-cellars'],
    notBefore: NOW - 100, expiresAt: NOW + 3600, ...over.mandate,
  };
  const signedMandate = signMandate(mandate, owner.sec);
  const nonce = 'nonce-1';
  const challenge = orderChallenge({ agentId, merchantId: order.merchantId, orderHash: order.orderHash, nonce });
  const registry: RegistryRecord = { registered: true, badgeVerified: true, ownerPublicKey: owner.pub, ...over.registry };
  const proof: ProofResult = { valid: true, ageOk: true, residency: 'GB', challenge, anchorTransactionHash: 'abc123', ...over.proof };
  const deps: Deps = {
    registry: { lookup: async () => registry },
    verifier: { verify: async () => proof },
    nonces: new MemoryNonceStore(),
    now: () => NOW,
  };
  const evidence: Evidence = { agentId, nonce, presentation: {}, signedMandate };
  return { deps, evidence, owner, signedMandate, agentId };
}
