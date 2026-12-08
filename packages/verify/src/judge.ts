import type { RefusalCode } from './types.js';

/**
 * Judge Mode: fire a set of attacks at a merchant's order endpoint and report which ones were refused, and for the right reason.
 *
 * It starts from ONE accepted request (the baseline, captured from a real flow) and changes it. So it needs no keys and no
 * identity of its own. Attacks that need a different identity (an under-age owner, a resident of another country) cannot be
 * made by changing a request, so they are listed as "not run" and never counted as passed.
 */

export type Wire = Record<string, any>;

export interface Attack {
  id: string;
  what: string;
  /** Any of these refusal codes counts as the right reason. */
  expect: RefusalCode[];
  /** Returns the request to send. `undefined` means send the baseline unchanged. */
  mutate?: (baseline: Wire) => Wire;
}

const clone = (w: Wire): Wire => JSON.parse(JSON.stringify(w));

export const ATTACKS: Attack[] = [
  { id: 'replay', what: 'Send the exact same accepted request a second time', expect: ['PROOF_REPLAYED'] },
  { id: 'other-basket', what: 'Reuse the proof for a different basket (order hash changed)', expect: ['PROOF_INVALID', 'PROOF_CHALLENGE_MISMATCH'], mutate: (b) => { const w = clone(b); w.order.orderHash = `${w.order.orderHash}-other`; return w; } },
  { id: 'other-nonce', what: 'Reuse the proof with a fresh nonce', expect: ['PROOF_INVALID', 'PROOF_CHALLENGE_MISMATCH'], mutate: (b) => { const w = clone(b); w.nonce = `${w.nonce}-fresh`; return w; } },
  { id: 'other-agent', what: 'Present the proof as a different agent', expect: ['AGENT_NOT_REGISTERED', 'AGENT_NOT_VERIFIED', 'MANDATE_NOT_FOR_AGENT', 'PROOF_INVALID', 'PROOF_CHALLENGE_MISMATCH'], mutate: (b) => { const w = clone(b); w.agentId = `${w.agentId}-other`; return w; } },
  { id: 'no-proof', what: 'Send no proof at all', expect: ['PROOF_INVALID'], mutate: (b) => { const w = clone(b); w.presentation = null; return w; } },
  { id: 'no-mandate', what: 'Send no owner mandate', expect: ['MANDATE_MISSING'], mutate: (b) => { const w = clone(b); delete w.signedMandate; return w; } },
  { id: 'tampered-mandate', what: 'Raise the spend limit inside the signed mandate', expect: ['MANDATE_BAD_SIGNATURE'], mutate: (b) => { const w = clone(b); w.signedMandate.mandate.maxPerOrder = `${w.signedMandate.mandate.maxPerOrder}0`; return w; } },
  { id: 'over-limit', what: 'Order far more than the mandate allows', expect: ['OVER_LIMIT'], mutate: (b) => { const w = clone(b); w.order.amount = '999999999999'; return w; } },
  { id: 'wrong-category', what: 'Order something outside the mandate categories', expect: ['MANDATE_CATEGORY_NOT_ALLOWED'], mutate: (b) => { const w = clone(b); w.order.category = 'not-on-the-mandate'; return w; } },
];

/** What cannot be tested by changing a request. Always shown, never counted as passed. */
export const NOT_RUN = [
  'under-age owner: needs a baseline from an identity below the age limit',
  'wrong residency: needs a baseline from an identity in another country',
  'expired mandate: needs a baseline whose mandate has expired',
];

export type Verdict = 'refused-correctly' | 'refused-wrong-reason' | 'ACCEPTED' | 'error';

export interface AttackResult { id: string; what: string; verdict: Verdict; status?: number; code?: string; detail: string }
export interface JudgeReport { endpoint: string; baseline: { accepted: boolean; status?: number; detail: string }; results: AttackResult[]; notRun: string[] }

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

async function post(endpoint: string, body: Wire, f: FetchLike): Promise<{ status: number; json?: any; error?: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await f(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await r.text();
    try { return { status: r.status, json: JSON.parse(text) }; } catch { return { status: r.status, error: `answer was not JSON: ${text.slice(0, 80)}` }; }
  } catch (e) {
    return { status: 0, error: e instanceof Error && e.name === 'AbortError' ? 'no answer in 15 s' : 'could not connect' };
  } finally { clearTimeout(timer); }
}

export async function runJudge(endpoint: string, baseline: Wire, f: FetchLike = fetch as unknown as FetchLike, attacks: Attack[] = ATTACKS): Promise<JudgeReport> {
  const first = await post(endpoint, baseline, f);
  const accepted = first.status === 200 && first.json?.allow === true;
  const report: JudgeReport = {
    endpoint,
    baseline: { accepted, status: first.status, detail: accepted ? 'accepted, as it must be' : (first.error ?? `refused: ${first.json?.code ?? first.status}. The baseline must be one request the merchant accepts; the attacks mean nothing without it`) },
    results: [],
    notRun: NOT_RUN,
  };
  if (!accepted) return report;
  for (const a of attacks) {
    const res = await post(endpoint, a.mutate ? a.mutate(baseline) : baseline, f);
    let verdict: Verdict, detail: string;
    if (res.error) { verdict = 'error'; detail = res.error; }
    else if (res.status === 200 && res.json?.allow === true) { verdict = 'ACCEPTED'; detail = 'the merchant accepted an attack: this is a hole'; }
    else if (res.json?.allow === false && a.expect.includes(res.json.code)) { verdict = 'refused-correctly'; detail = res.json.code; }
    else if (res.json?.allow === false) { verdict = 'refused-wrong-reason'; detail = `refused with ${res.json.code}, expected ${a.expect.join(' or ')}`; }
    else { verdict = 'error'; detail = `unexpected answer (status ${res.status})`; }
    report.results.push({ id: a.id, what: a.what, verdict, status: res.status, code: res.json?.code, detail });
  }
  return report;
}

export const holes = (r: JudgeReport): number => r.results.filter((x) => x.verdict === 'ACCEPTED').length;
export const passed = (r: JudgeReport): number => r.results.filter((x) => x.verdict === 'refused-correctly').length;

export function renderJudge(r: JudgeReport): string {
  const L = [`# Judge Mode report`, '', `Endpoint: ${r.endpoint}`, `Baseline: ${r.baseline.detail}`, ''];
  if (r.results.length) {
    L.push('| Attack | What it does | Result |', '|---|---|---|');
    for (const x of r.results) L.push(`| ${x.id} | ${x.what} | ${x.verdict === 'refused-correctly' ? 'REFUSED' : x.verdict}: ${x.detail} |`);
    L.push('', `**${passed(r)} of ${r.results.length} attacks refused for the right reason.${holes(r) ? ` ${holes(r)} ACCEPTED: fix these first.` : ''}**`);
  }
  L.push('', 'Not run (cannot be made by changing a request, so they are not counted as passed):', ...r.notRun.map((n) => `- ${n}`));
  return L.join('\n');
}
