import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import type { Decision, RefusalCode } from './types.js';

/**
 * Signed, hash-chained decision receipts. Every order the merchant decides on (allowed or refused) gets one.
 * Each receipt carries the hash of the one before it, so removing, editing or reordering any receipt breaks the chain,
 * and the merchant's signature shows who wrote it. No personal data: only ids, the outcome and the refusal code.
 * The head hash can be anchored on chain (scripts/anchor-head.mjs) to prove the log existed in this form at that time.
 */
export interface Receipt {
  seq: number;
  at: number;
  orderId: string;
  agentId: string;
  outcome: 'allow' | 'refuse';
  code?: RefusalCode;
  anchorTransactionHash?: string;
  prevHash: string;
  hash: string;
  /** ed25519 signature of `hash`, hex. */
  signature: string;
}

export const GENESIS = '0'.repeat(64);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** The fields that are hashed, in a fixed order. Optional fields are written as null so absence is unambiguous. */
function body(r: Omit<Receipt, 'hash' | 'signature'>): string {
  return JSON.stringify([r.seq, r.at, r.orderId, r.agentId, r.outcome, r.code ?? null, r.anchorTransactionHash ?? null, r.prevHash]);
}

const rawPub = (k: KeyObject) => createPublicKey(k).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const fromSeed = (seedHex: string): KeyObject => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
const pubFromHex = (hex: string): KeyObject => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });

export function newReceiptSeed(): string {
  const { privateKey } = generateKeyPairSync('ed25519');
  return privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('hex');
}

export class ReceiptLog {
  readonly receipts: Receipt[] = [];
  private readonly key: KeyObject;
  readonly publicKey: string;
  constructor(seedHex: string, private readonly file?: string) {
    if (!/^[0-9a-f]{64}$/i.test(seedHex)) throw new Error('the receipt key must be 64 hex characters');
    this.key = fromSeed(seedHex);
    this.publicKey = rawPub(this.key);
    if (file && existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) if (line.trim()) this.receipts.push(JSON.parse(line) as Receipt);
      const check = verifyReceipts(this.receipts, this.publicKey);
      if (!check.ok) throw new Error(`the receipt file ${file} does not verify (${check.reason}); refusing to extend it`);
    }
  }

  get head(): { seq: number; hash: string; publicKey: string } {
    const last = this.receipts[this.receipts.length - 1];
    return { seq: last ? last.seq : 0, hash: last ? last.hash : GENESIS, publicKey: this.publicKey };
  }

  append(at: number, orderId: string, agentId: string, decision: Decision): Receipt {
    const prev = this.receipts[this.receipts.length - 1];
    const base: Omit<Receipt, 'hash' | 'signature'> = {
      seq: (prev?.seq ?? 0) + 1, at, orderId, agentId,
      outcome: decision.allow ? 'allow' : 'refuse',
      ...(decision.allow ? (decision.anchorTransactionHash ? { anchorTransactionHash: decision.anchorTransactionHash } : {}) : { code: decision.code }),
      prevHash: prev?.hash ?? GENESIS,
    };
    const hash = sha(body(base));
    const receipt: Receipt = { ...base, hash, signature: sign(null, Buffer.from(hash, 'hex'), this.key).toString('hex') };
    this.receipts.push(receipt);
    if (this.file) appendFileSync(this.file, `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
    return receipt;
  }
}

export type ChainCheck = { ok: true; count: number; head: string } | { ok: false; reason: string; seq: number };

/** Verify a whole receipt list against the merchant's public key (hex). Nothing but the list and the key is needed. */
export function verifyReceipts(receipts: Receipt[], publicKeyHex: string): ChainCheck {
  let prev = GENESIS;
  let pub: KeyObject;
  try { pub = pubFromHex(publicKeyHex); } catch { return { ok: false, reason: 'the public key is not valid', seq: 0 }; }
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i]!;
    if (r.seq !== i + 1) return { ok: false, reason: 'a receipt is missing or out of order', seq: r.seq };
    if (r.prevHash !== prev) return { ok: false, reason: 'the chain link to the previous receipt is broken', seq: r.seq };
    if (sha(body(r)) !== r.hash) return { ok: false, reason: 'a receipt was edited (its hash does not match its content)', seq: r.seq };
    let good = false;
    try { good = verify(null, Buffer.from(r.hash, 'hex'), pub, Buffer.from(r.signature, 'hex')); } catch { /* bad hex is a bad signature */ }
    if (!good) return { ok: false, reason: 'the signature is not the merchant\'s', seq: r.seq };
    prev = r.hash;
  }
  return { ok: true, count: receipts.length, head: prev };
}
