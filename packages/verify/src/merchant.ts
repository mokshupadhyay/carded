import { createServer, type Server } from 'node:http';
import { verifyOrder, type Deps } from './policy.js';
import type { ReceiptLog } from './receipts.js';
import type { Decision, Order, Policy, SignedMandate } from './types.js';

export interface AuditEntry {
  at: number;
  orderId: string;
  agentId: string;
  decision: Decision;
}

export interface MerchantOptions {
  policy: Policy;
  deps: Deps;
  audit?: AuditEntry[];
  /** When set, every decision (allowed or refused) also gets a signed, hash-chained receipt. */
  receipts?: ReceiptLog;
}

interface WireOrder { orderId: string; category: string; amount: string; orderHash: string }
interface WireMandate { mandate: Record<string, unknown> & { maxPerOrder: string }; signatureHex: string }

const bad = (status: number, error: string) => ({ status, body: { error } });

/** Pure request handler: POST /orders {order, agentId, nonce, presentation, signedMandate}. */
export async function handleOrder(raw: unknown, opts: MerchantOptions): Promise<{ status: number; body: unknown }> {
  const r = raw as {
    order?: WireOrder; agentId?: string; nonce?: string; presentation?: unknown; signedMandate?: WireMandate;
  };
  if (!r?.order || typeof r.agentId !== 'string' || typeof r.nonce !== 'string') return bad(400, 'order, agentId and nonce are required');
  if (!/^\d+$/.test(r.order.amount ?? '')) return bad(400, 'amount must be a decimal string of minor units');

  const order: Order = {
    merchantId: opts.policy.merchantId,
    orderId: r.order.orderId,
    category: r.order.category,
    amount: BigInt(r.order.amount),
    orderHash: r.order.orderHash,
  };
  let signedMandate: SignedMandate | undefined;
  if (r.signedMandate) {
    const m = r.signedMandate.mandate;
    if (!/^\d+$/.test(m.maxPerOrder ?? '')) return bad(400, 'maxPerOrder must be a decimal string');
    signedMandate = { mandate: { ...m, maxPerOrder: BigInt(m.maxPerOrder) } as SignedMandate['mandate'], signatureHex: r.signedMandate.signatureHex };
  }
  const decision = await verifyOrder(
    order,
    { agentId: r.agentId, nonce: r.nonce, presentation: r.presentation, signedMandate },
    opts.policy,
    opts.deps,
  );
  opts.audit?.push({ at: opts.deps.now(), orderId: order.orderId, agentId: r.agentId, decision });
  opts.receipts?.append(opts.deps.now(), order.orderId, r.agentId, decision);
  return { status: decision.allow ? 200 : 403, body: decision };
}

export function startMerchant(opts: MerchantOptions, port: number): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/audit') return send(200, opts.audit ?? []);
    if (req.method !== 'POST' || req.url !== '/orders') return send(404, { error: 'not found' });
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1_000_000) req.destroy(); });
    req.on('end', async () => {
      try { const out = await handleOrder(JSON.parse(data), opts); send(out.status, out.body); }
      catch { send(400, { error: 'invalid request' }); }
    });
  }).listen(port);
}
