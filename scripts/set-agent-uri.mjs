#!/usr/bin/env node
// Pin the SHA-256 of the card your agent serves on chain (CIS-8004 setAgentURI).
//   node scripts/set-agent-uri.mjs <token_id> <agent_uri>          dry run: shows exactly what would be sent
//   node scripts/set-agent-uri.mjs <token_id> <agent_uri> --send   signs with keys/private.export and submits
// The key file is read here, on your machine, and never printed. TESTNET ONLY: a key that is not a testnet export is refused.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  AccountTransactionType, CcdAmount, ContractAddress, Energy, Parameter, ReceiveName, SequenceNumber,
  TransactionExpiry, buildAccountSigner, parseWallet, signTransaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

const [tokenId, agentUri, flag] = process.argv.slice(2);
const send = flag === '--send';
if (!/^\d+$/.test(tokenId ?? '') || !/^https:\/\//.test(agentUri ?? '')) {
  console.error('usage: node scripts/set-agent-uri.mjs <token_id> <https agent_uri> [--send]'); process.exit(2);
}
const keyFile = process.env.KEY_FILE ?? 'keys/private.export';
const text = readFileSync(keyFile, 'utf8');
const exported = JSON.parse(text);
if (exported.environment !== 'testnet') { console.error(`refusing: ${keyFile} is not a testnet export`); process.exit(2); }
const sender = exported.value.address;

// 1. Hash the card exactly as it is served right now (this is what verifiers will compare against).
const res = await fetch(agentUri, { redirect: 'error', headers: { 'cache-control': 'no-cache' } });
if (!res.ok) { console.error(`could not fetch the card: HTTP ${res.status}`); process.exit(1); }
const hash = createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');

// 2. Ask the registry service to build the call (it holds no keys).
const mcp = await fetch('https://agent-registry-mcp.concordium.com/mcp', {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'build_set_agent_uri',
    arguments: { token_id: Number(tokenId), agent_uri: agentUri, metadata_hash_hex: hash, sender, network: 'testnet' } } }),
});
const body = await mcp.text();
const built = JSON.parse(JSON.parse(body.match(/\{.*\}/s)[0]).result.content[0].text);
const energy = built.suggested_energy;

console.log(`network   : testnet`);
console.log(`contract  : ${built.contract_address.index},${built.contract_address.subindex}  ${built.receive_name}`);
console.log(`token     : ${tokenId}`);
console.log(`agent_uri : ${agentUri}`);
console.log(`card hash : ${hash}`);
console.log(`sender    : ${sender}`);
if (!send) { console.log('\nDRY RUN: nothing was sent. Re-run with --send to sign and submit.'); process.exit(0); }

// 3. Sign with the account key and submit.
const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const { AccountAddress } = await import('@concordium/web-sdk');
const senderAddr = AccountAddress.fromBase58(sender);
const nonce = await client.getNextAccountNonce(senderAddr);
const tx = {
  type: AccountTransactionType.Update,
  header: { sender: senderAddr, nonce: nonce.nonce, expiry: TransactionExpiry.futureMinutes(30) },
  payload: {
    amount: CcdAmount.zero(),
    address: ContractAddress.create(BigInt(built.contract_address.index), BigInt(built.contract_address.subindex)),
    receiveName: ReceiveName.fromString(built.receive_name),
    message: Parameter.fromHexString(built.parameter_hex),
    maxContractExecutionEnergy: Energy.create(energy),
  },
};
let txHash;
try {
  const signature = await signTransaction(tx, buildAccountSigner(parseWallet(text)));
  txHash = await client.sendAccountTransaction(tx, signature);
} catch (e) {
  console.error(`\nthe node did not accept the transaction: ${e?.message ?? e}`);
  console.error('Usual causes: the key file does not belong to the sender account, or the account has too little CCD.');
  process.exit(1);
}
console.log(`\nsubmitted: ${txHash.toString()}`);
console.log(`explorer : https://ccdexplorer.io/testnet/transaction/${txHash.toString()}`);
console.log('waiting for finalization…');
const out = await client.waitForTransactionFinalization(txHash);
console.log('finalized. outcome:', out.summary?.type === 'accountTransaction' && out.summary.transactionType ? out.summary.transactionType : 'see explorer');
