import { signMandate } from './mandate.js';
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { orderChallenge } from './challenge.js';
import { handleOrder, type MerchantOptions } from './merchant.js';
import { buildCreateRequest } from './verifierHttp.js';

export interface RequestOptions {
  verifierUrl: string;
  merchantId: string;
  issuers: string[];
  minAgeYears: number;
  country?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  newNonce?: () => string;
}

const bad = (status: number, error: string) => ({ status, body: { error } });
const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/**
 * POST /verification-request {agentId, connectionId, order:{orderId, orderHash}}
 * The merchant picks a fresh nonce, binds it with the agent, merchant and basket into the order challenge, and asks the
 * Verifier Service for a verification request carrying that challenge. The owner's wallet answers it; the answer comes
 * back to POST /orders together with the nonce.
 */
export async function handleVerificationRequest(raw: unknown, o: RequestOptions): Promise<{ status: number; body: unknown }> {
  const r = raw as { agentId?: unknown; connectionId?: unknown; order?: { orderId?: unknown; orderHash?: unknown } };
  if (!str(r?.agentId) || !str(r.connectionId) || !str(r.order?.orderId) || !str(r.order?.orderHash)) {
    return bad(400, 'agentId, connectionId, order.orderId and order.orderHash are required');
  }
  const nonce = (o.newNonce ?? randomUUID)();
  const challenge = orderChallenge({ agentId: r.agentId, merchantId: o.merchantId, orderHash: r.order.orderHash as string, nonce });
  const body = buildCreateRequest({
    connectionId: r.connectionId, resourceId: r.order.orderId as string, challenge, merchantId: o.merchantId,
    issuers: o.issuers, minAgeYears: o.minAgeYears, country: o.country, now: o.now?.(),
  });
  let res: Response;
  try {
    res = await (o.fetchImpl ?? fetch)(`${o.verifierUrl}/verifiable-presentations/create-verification-request`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch { return bad(502, 'the Verifier Service could not be reached'); }
  if (!res.ok) return bad(502, `the Verifier Service answered ${res.status}`);
  return { status: 200, body: { nonce, challenge, verificationRequest: await res.json() } };
}

/** Local demo only (DEMO=1): serves the wallet page and relays the wallet's answer to the Verifier Service. Not for production. */
export interface DemoOptions {
  page: string; sdk: string;
  /** Local-demo stand-in for the buyer's owner: signs the mandate. In production the owner signs on their own device. */
  ownerSeedHex: string; ownerPublicKey: string;
}

/** Builds the POST /orders body the buyer agent would send, from what the wallet page collected. Demo only. */
export function buildDemoOrder(body: any, demo: DemoOptions, merchantId: string, nowSec: number): Record<string, unknown> | undefined {
  if (!body?.presentation || !body?.verificationRequest || typeof body.nonce !== 'string' || typeof body.agentId !== 'string' || typeof body.orderId !== 'string') return undefined;
  const mandate = { agentId: body.agentId, ownerPublicKey: demo.ownerPublicKey, maxPerOrder: 10_000n, categories: ['wine'], merchants: [merchantId], notBefore: nowSec - 60, expiresAt: nowSec + 3600 };
  const signed = signMandate(mandate, demo.ownerSeedHex);
  return {
    order: { orderId: body.orderId, category: 'wine', amount: '4500', orderHash: `hash-${body.orderId}` },
    agentId: body.agentId, nonce: body.nonce,
    presentation: { auditRecordId: `demo-${nowSec}-${body.nonce.slice(0, 6)}`, presentation: body.presentation, verificationRequest: body.verificationRequest },
    signedMandate: { mandate: { ...signed.mandate, maxPerOrder: signed.mandate.maxPerOrder.toString() }, signatureHex: signed.signatureHex },
  };
}
export interface ServerOptions { merchant: MerchantOptions; request: RequestOptions; demo?: DemoOptions }

/** Sends the wallet's presentation to the Verifier Service and returns its raw answer, so the demo shows what really happened. */
export async function relayPresentation(body: any, verifierUrl: string, fetchImpl: typeof fetch = fetch): Promise<{ status: number; body: unknown }> {
  if (!body?.presentation || !body?.verificationRequest) return { status: 400, body: { error: 'presentation and verificationRequest are required' } };
  try {
    const res = await fetchImpl(`${verifierUrl}/verifiable-presentations/verify`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ auditRecordId: `demo-${Date.now()}`, presentation: body.presentation, verificationRequest: body.verificationRequest }),
    });
    const text = await res.text();
    let parsed: unknown = text; try { parsed = JSON.parse(text); } catch { /* keep text */ }
    return { status: 200, body: { verifierStatus: res.status, verifierAnswer: parsed } };
  } catch { return { status: 502, body: { error: 'the Verifier Service could not be reached' } }; }
}

async function demoOrder(body: unknown, opts: ServerOptions): Promise<{ status: number; body: unknown }> {
  const raw = buildDemoOrder(body, opts.demo!, opts.merchant.policy.merchantId, Math.floor(Date.now() / 1000));
  // Capture mode: keep the unused request body for Judge Mode instead of submitting it (submitting would spend its nonce).
  if (raw && (body as { capture?: boolean }).capture) {
    writeFileSync('demo-baseline.json', JSON.stringify(raw, null, 1), { mode: 0o600 });
    return { status: 200, body: { captured: 'demo-baseline.json', note: 'not submitted; run carded-judge with it' } };
  }
  return raw ? handleOrder(raw, opts.merchant) : { status: 400, body: { error: 'nonce, agentId, orderId, presentation and verificationRequest are required' } };
}

export function startServer(opts: ServerOptions, port: number): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
    if (req.method === 'GET' && req.url === '/audit') return send(200, opts.merchant.audit ?? []);
    // Public on purpose: anyone can verify the chain with the merchant's public key. Receipts hold no personal data.
    if (req.method === 'GET' && req.url === '/receipts' && opts.merchant.receipts) return send(200, { publicKey: opts.merchant.receipts.publicKey, head: opts.merchant.receipts.head, receipts: opts.merchant.receipts.receipts });
    if (opts.demo && req.method === 'GET' && (req.url === '/' || req.url === '/demo')) { res.writeHead(200, { 'content-type': 'text/html' }); return void res.end(opts.demo.page); }
    if (opts.demo && req.method === 'GET' && req.url === '/sdk.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return void res.end(opts.demo.sdk); }
    const route = req.method === 'POST' && (req.url === '/demo/complete' || req.url === '/demo/order') && opts.demo ? (req.url as '/demo/complete' | '/demo/order') : req.method === 'POST' && (req.url === '/orders' || req.url === '/verification-request') ? req.url : undefined;
    if (!route) return send(404, { error: 'not found' });
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1_000_000) req.destroy(); });
    req.on('end', async () => {
      try {
        const body = JSON.parse(data);
        const out = route === '/orders' ? await handleOrder(body, opts.merchant) : route === '/demo/complete' ? await relayPresentation(body, opts.request.verifierUrl) : route === '/demo/order' ? await demoOrder(body, opts) : await handleVerificationRequest(body, opts.request);
        send(out.status, out.body);
      } catch { send(400, { error: 'invalid request' }); }
    });
  }).listen(port);
}
