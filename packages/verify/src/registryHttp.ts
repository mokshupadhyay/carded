import type { RegistryAdapter, RegistryRecord } from './types.js';

/**
 * Registry adapter over the hosted Concordium Agent Registry REST API (GET /v1/check-badge/{id}?network=...).
 * The agentId used everywhere in Carded is the badge's CIS-2 token address (base58).
 *
 * What the API returns (confirmed on testnet, 9 Dec 2026): `badge_valid`, `checks`, `issues`, `on_chain{owner_account,status,metadata_hash_hex,...}` and `network`.
 * Nothing else is read here.
 * The owner of a registered agent on chain is an ACCOUNT ADDRESS, but our mandates are signed with an ed25519 PUBLIC KEY.
 * Those are different things, so the caller must say how to get the key for an account (`ownerKeyFor`). It is a required
 * option on purpose: without it the policy would skip the "mandate signed by the registered owner" check.
 */

export type FetchJson = (url: string, init: { signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

export interface RegistryHttpOptions {
  baseUrl?: string;
  network: 'testnet' | 'mainnet' | 'devnet';
  /** Public key of the owner account, as hex. Return undefined if it cannot be found: the agent is then treated as unverified. */
  ownerKeyFor: (ownerAccount: string) => Promise<string | undefined>;
  fetchJson?: FetchJson;
  timeoutMs?: number;
}

const BASE = 'https://agent-registry-mcp.concordium.com';
const unknown: RegistryRecord = { registered: false, badgeVerified: false };

/** Pick the owner account out of `on_chain`, whichever of the likely field names the API uses. Unknown shapes give undefined. */
function ownerAccountOf(onChain: unknown): string | undefined {
  if (!onChain || typeof onChain !== 'object') return undefined;
  const o = onChain as Record<string, unknown>;
  for (const k of ['owner', 'owner_account', 'ownerAccount', 'account']) if (typeof o[k] === 'string' && o[k]) return o[k] as string;
  return undefined;
}

export class HttpRegistry implements RegistryAdapter {
  private readonly base: string;
  private readonly f: FetchJson;
  constructor(private readonly opts: RegistryHttpOptions) {
    this.base = (opts.baseUrl ?? BASE).replace(/\/+$/, '');
    this.f = opts.fetchJson ?? (fetch as unknown as FetchJson);
  }

  async lookup(agentId: string): Promise<RegistryRecord> {
    // An agent id is put into a URL path, so refuse anything that is not a plain token address.
    if (!/^[1-9A-HJ-NP-Za-km-z]{10,64}$/.test(agentId)) return unknown;
    const url = `${this.base}/v1/check-badge/${agentId}?network=${this.opts.network}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? 15_000);
    let res: { status: number; text(): Promise<string> };
    try { res = await this.f(url, { signal: ctl.signal }); } finally { clearTimeout(timer); }
    if (res.status === 404) return unknown;
    if (res.status !== 200) throw new Error(`registry answered ${res.status}`);
    let body: Record<string, unknown>;
    try { body = JSON.parse(await res.text()); } catch { throw new Error('registry answer was not JSON'); }

    // The service resolves the network from the badge itself, not from the one we asked about. A badge from another
    // network (seen live: a mainnet badge answered a testnet query) must never count here.
    if (typeof body.network === 'string' && body.network !== this.opts.network) return unknown;
    const registered = body.on_chain != null;
    const badgeVerified = registered && body.badge_valid === true;
    if (!badgeVerified) return { registered, badgeVerified: false };
    const account = ownerAccountOf(body.on_chain);
    const key = account ? await this.opts.ownerKeyFor(account) : undefined;
    // Without the owner's key the mandate cannot be tied to the registered owner, so do not call the agent verified.
    if (!key) return { registered: true, badgeVerified: false };
    return { registered: true, badgeVerified: true, ownerPublicKey: key };
  }
}
