#!/usr/bin/env node
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { HttpRegistry } from './registryHttp.js';
import { ReceiptLog, newReceiptSeed } from './receipts.js';
import { MemoryNonceStore } from './nonceStore.js';
import { startServer } from './server.js';
import { createVerifierHttp } from './verifierHttp.js';
import type { AuditEntry } from './merchant.js';

// carded-serve: the merchant. Settings come from the environment (see .env.example).
const env = (k: string, d?: string): string => {
  const v = process.env[k] ?? d;
  if (v === undefined || v === '') { console.error(`missing setting ${k} (see .env.example)`); process.exit(2); }
  return v;
};
const num = (k: string, d: number): number => {
  const n = Number(env(k, String(d)));
  if (!Number.isInteger(n) || n < 0) { console.error(`${k} must be a whole number`); process.exit(2); }
  return n;
};

const network = env('CONCORDIUM_NETWORK', 'testnet') as 'testnet' | 'mainnet' | 'devnet';
const verifierUrl = env('VERIFIER_SERVICE_URL', 'http://localhost:8000');
const merchantId = env('MERCHANT_ID');
const minAgeYears = num('REQUIRED_AGE', 18);
const country = process.env.REQUIRED_COUNTRY || undefined;
const issuers = env('IDENTITY_PROVIDERS', 'did:ccd:testnet:idp:0,did:ccd:testnet:idp:1,did:ccd:testnet:idp:2,did:ccd:testnet:idp:3').split(',');

// Owner account address -> ed25519 public key (hex). A plain file the operator writes: {"<account address>": "<public key hex>"}.
// The registry gives the owner as an account address, but mandates are signed with the key, so the two must be linked.
const owners = JSON.parse(readFileSync(env('OWNER_KEYS_FILE', 'owner-keys.json'), 'utf8')) as Record<string, string>;

// The receipt signing key is the merchant's own. First run creates it (mode 600) next to the receipt log.
const keyFile = env('RECEIPT_KEY_FILE', 'receipt-key.txt');
if (!existsSync(keyFile)) writeFileSync(keyFile, newReceiptSeed(), { mode: 0o600 });
const receipts = new ReceiptLog(readFileSync(keyFile, 'utf8').trim(), env('RECEIPT_LOG_FILE', 'receipts.jsonl'));
console.log(`receipts: public key ${receipts.publicKey} (publish this so others can verify)`);

// Demo only: a stand-in owner key signs the mandate; it is linked to the registered owner account so the registry check passes.
let demoOwner: { seed: string; pub: string } | undefined;
if (process.env.DEMO === '1') {
  const account = env('DEMO_OWNER_ACCOUNT');
  const f = 'demo-owner-key.txt';
  if (!existsSync(f)) writeFileSync(f, newReceiptSeed(), { mode: 0o600 });
  const seed = readFileSync(f, 'utf8').trim();
  demoOwner = { seed, pub: new ReceiptLog(seed).publicKey };
  owners[account] = demoOwner.pub;
}

const audit: AuditEntry[] = [];
const server = startServer({
  merchant: {
    policy: { merchantId, requiredCountry: country },
    deps: {
      registry: new HttpRegistry({ network, baseUrl: process.env.REGISTRY_URL, ownerKeyFor: async (a) => owners[a] }),
      verifier: createVerifierHttp({ baseUrl: verifierUrl, minAgeYears, requiredCountry: country }),
      nonces: new MemoryNonceStore(),
      now: () => Math.floor(Date.now() / 1000),
    },
    audit,
    receipts,
  },
  request: { verifierUrl, merchantId, issuers, minAgeYears, country },
  ...(process.env.DEMO === '1' ? { demo: { page: readFileSync(new URL('../../../../demo/index.html', import.meta.url), 'utf8'), report: existsSync(new URL('../../../../docs/judge-report.md', import.meta.url)) ? readFileSync(new URL('../../../../docs/judge-report.md', import.meta.url), 'utf8') : undefined, ownerSeedHex: demoOwner!.seed, ownerPublicKey: demoOwner!.pub, sdk: readFileSync(new URL('../min/concordium.web.min.js', pathToFileURL(createRequire(import.meta.url).resolve('@concordium/web-sdk'))), 'utf8') } } : {}),
}, num('PORT', 3000));
console.log(`carded merchant "${merchantId}" listening on :${num('PORT', 3000)} (${network}, age ${minAgeYears}+${country ? `, country ${country}` : ''})`);
process.on('SIGINT', () => server.close(() => process.exit(0)));
