#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { verifyReceipts, type Receipt } from './receipts.js';

// carded-receipts <receipts.json|jsonl|URL> <merchant public key hex>
// Checks the whole chain. Prints the head hash, which can be written on chain to date the log.
const [src, key] = process.argv.slice(2);
if (!src || !key) { console.error('usage: carded-receipts <file or https URL> <merchant public key hex>'); process.exit(2); }
const raw = /^https?:\/\//.test(src) ? await (await fetch(src)).text() : readFileSync(src, 'utf8');
let list: Receipt[];
try {
  const j = JSON.parse(raw);
  list = Array.isArray(j) ? j : j.receipts;
} catch {
  list = raw.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}
const r = verifyReceipts(list, key);
if (!r.ok) { console.log(`INVALID at receipt ${r.seq}: ${r.reason}`); process.exit(1); }
const refused = list.filter((x) => x.outcome === 'refuse').length;
console.log(`VALID: ${r.count} receipts (${list.length - refused} allowed, ${refused} refused). head ${r.head}`);
