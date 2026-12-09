import { describe, expect, it } from 'vitest';
import { HttpRegistry, type FetchJson } from '../src/registryHttp.js';

// Most answers below are SIMULATED. The two marked REAL are trimmed copies of live answers from the testnet registry (9 Dec 2026).
const TOKEN = 'Mf22tDVkPKjbJDCFK4W73';
const reply = (status: number, body: unknown): FetchJson => async () => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const KEY = 'ab'.repeat(32);
// key === null means "the owner's key cannot be found" (undefined would fall back to the default).
const make = (f: FetchJson, key: string | null = KEY) => new HttpRegistry({ network: 'testnet', ownerKeyFor: async () => key ?? undefined, fetchJson: f });

describe('registry adapter', () => {
  it('calls the testnet check-badge endpoint for the token address', async () => {
    let seen = '';
    await make(async (u) => { seen = u; return { status: 404, text: async () => '' }; }).lookup(TOKEN);
    expect(seen).toBe(`https://agent-registry-mcp.concordium.com/v1/check-badge/${TOKEN}?network=testnet`);
  });

  it('returns registered and verified with the owner key for a valid badge', async () => {
    const r = await make(reply(200, { badge_valid: true, on_chain: { owner: '3abc' } })).lookup(TOKEN);
    expect(r).toEqual({ registered: true, badgeVerified: true, ownerPublicKey: KEY });
  });

  it('treats a 404 as not registered', async () => {
    expect(await make(reply(404, '')).lookup(TOKEN)).toEqual({ registered: false, badgeVerified: false });
  });

  it('registered but invalid badge is not verified', async () => {
    const r = await make(reply(200, { badge_valid: false, issues: ['hash mismatch'], on_chain: { owner: '3abc' } })).lookup(TOKEN);
    expect(r).toEqual({ registered: true, badgeVerified: false });
  });

  it('does not call an agent verified when the owner key cannot be found', async () => {
    const r = await make(reply(200, { badge_valid: true, on_chain: { owner: '3abc' } }), null).lookup(TOKEN);
    expect(r.badgeVerified).toBe(false);
  });

  it('does not call an agent verified when the answer has no on_chain part', async () => {
    expect((await make(reply(200, { badge_valid: true })).lookup(TOKEN)).badgeVerified).toBe(false);
  });

  it('refuses an agent id that is not a plain token address, without calling the network', async () => {
    let called = false;
    const r = await make(async () => { called = true; return { status: 200, text: async () => '{}' }; }).lookup('../../etc/passwd?x=1');
    expect(called).toBe(false);
    expect(r.registered).toBe(false);
  });

  it('throws on a server error and on a non-JSON answer, so a broken registry is never read as "not registered"', async () => {
    await expect(make(reply(500, 'boom')).lookup(TOKEN)).rejects.toThrow('registry answered 500');
    await expect(make(reply(200, '<html>')).lookup(TOKEN)).rejects.toThrow('not JSON');
  });

  // REAL: what the live registry said about our own agent while its card hash was not yet pinned on chain.
  const REAL_OURS = {
    token_id: 2067, token_address: 'JyP9UFEKoGijB9QfoXwhf', network: 'testnet', badge_valid: false,
    on_chain: { owner_account: '46qTirtX86h6FVjHpqvPsGLzWCzD7XH3u1WR1remkfVmUqHB3Z', status: 'Active', metadata_hash_hex: '59e6c1c9' },
    checks: { on_chain_agent_found: true, status_active: true, hash_matches_on_chain: false, badge_present: true, owner_matches: true },
    issues: [{ severity: 'error', field: 'metadata_hash', message: 'card SHA-256 does not match the on-chain metadata_hash' }],
  };
  it('REAL: a registered agent whose card hash is not pinned is registered but not verified', async () => {
    expect(await make(reply(200, REAL_OURS)).lookup('JyP9UFEKoGijB9QfoXwhf')).toEqual({ registered: true, badgeVerified: false });
  });
  it('REAL (live answer for token 2067 after pinning: badge_valid true, issues empty): the same agent is verified, with the owner key', async () => {
    const ok = { ...REAL_OURS, badge_valid: true, issues: [] };
    expect(await make(reply(200, ok)).lookup('JyP9UFEKoGijB9QfoXwhf')).toEqual({ registered: true, badgeVerified: true, ownerPublicKey: KEY });
  });

  // REAL: a mainnet badge answered a query that asked for testnet (`network: mainnet`, `queried_network: testnet`).
  it('REAL: refuses a badge from another network even though the answer says it is valid', async () => {
    const mainnetBadge = { ...REAL_OURS, token_address: 'Mf22tDVkPKjbJDCFK4W73', network: 'mainnet', queried_network: 'testnet', badge_valid: true, issues: [] };
    expect(await make(reply(200, mainnetBadge)).lookup('Mf22tDVkPKjbJDCFK4W73')).toEqual({ registered: false, badgeVerified: false });
  });
});
