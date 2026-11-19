import { createPublicKey, createPrivateKey, sign, verify, type KeyObject } from 'node:crypto';
import type { Mandate, SignedMandate } from './types.js';

/** Canonical bytes: fixed key order, bigint as decimal string, sorted lists. */
export function mandateBytes(m: Mandate): Buffer {
  const canonical = JSON.stringify({
    v: 1,
    agentId: m.agentId,
    ownerPublicKey: m.ownerPublicKey.toLowerCase(),
    maxPerOrder: m.maxPerOrder.toString(),
    categories: [...m.categories].sort(),
    merchants: [...m.merchants].sort(),
    notBefore: m.notBefore,
    expiresAt: m.expiresAt,
  });
  return Buffer.from(canonical, 'utf8');
}

// Raw ed25519 keys are wrapped in the fixed DER prefixes Node expects.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function publicKeyFromHex(hex: string): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });
}

export function privateKeyFromHex(hex: string): KeyObject {
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(hex, 'hex')]), format: 'der', type: 'pkcs8' });
}

/** Owner side: sign a mandate with the account's ed25519 secret key (hex, 32 bytes). */
export function signMandate(m: Mandate, secretKeyHex: string): SignedMandate {
  const signature = sign(null, mandateBytes(m), privateKeyFromHex(secretKeyHex));
  return { mandate: m, signatureHex: signature.toString('hex') };
}

/** Merchant side: true only when the signature matches the mandate's own owner key. Never throws. */
export function mandateSignatureValid(s: SignedMandate): boolean {
  try {
    return verify(null, mandateBytes(s.mandate), publicKeyFromHex(s.mandate.ownerPublicKey), Buffer.from(s.signatureHex, 'hex'));
  } catch {
    return false;
  }
}
