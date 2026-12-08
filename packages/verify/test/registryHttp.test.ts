import { describe, expect, it } from 'vitest';
import { HttpRegistry, type FetchJson } from '../src/registryHttp.js';

// The registry answers below are SIMULATED from the documented field names (badge_valid, on_chain). They are not
// recordings of the live service. Check one real testnet badge before relying on the field names.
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
});
