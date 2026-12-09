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
export interface DemoOptions { page: string; sdk: string }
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

export function startServer(opts: ServerOptions, port: number): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
    if (req.method === 'GET' && req.url === '/audit') return send(200, opts.merchant.audit ?? []);
    // Public on purpose: anyone can verify the chain with the merchant's public key. Receipts hold no personal data.
    if (req.method === 'GET' && req.url === '/receipts' && opts.merchant.receipts) return send(200, { publicKey: opts.merchant.receipts.publicKey, head: opts.merchant.receipts.head, receipts: opts.merchant.receipts.receipts });
    if (opts.demo && req.method === 'GET' && (req.url === '/' || req.url === '/demo')) { res.writeHead(200, { 'content-type': 'text/html' }); return void res.end(opts.demo.page); }
    if (opts.demo && req.method === 'GET' && req.url === '/sdk.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return void res.end(opts.demo.sdk); }
    const route = req.method === 'POST' && req.url === '/demo/complete' && opts.demo ? '/demo/complete' : req.method === 'POST' && (req.url === '/orders' || req.url === '/verification-request') ? req.url : undefined;
    if (!route) return send(404, { error: 'not found' });
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1_000_000) req.destroy(); });
    req.on('end', async () => {
      try {
        const body = JSON.parse(data);
        const out = route === '/orders' ? await handleOrder(body, opts.merchant) : route === '/demo/complete' ? await relayPresentation(body, opts.request.verifierUrl) : await handleVerificationRequest(body, opts.request);
        send(out.status, out.body);
      } catch { send(400, { error: 'invalid request' }); }
    });
  }).listen(port);
}
