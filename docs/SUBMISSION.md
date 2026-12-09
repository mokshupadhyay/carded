# Carded: submission write-up (draft)

**One line:** the merchant-side check that lets a shop sell age-restricted goods to an AI agent, learning only "verified adult, right country", plus an attack suite that proves the refusals hold.

## Problem
Shops selling age- or region-restricted goods cannot accept AI agents: they cannot tell if an eligible adult stands behind the agent, and the only fix today is handing the agent your ID. Many registry agents already pay over x402, but few help the *seller* decide whether to accept the order.

## What Carded does
For each order the merchant checks, in this order: (1) the agent is registered and its Verified by Concordium badge is valid on the right network; (2) the owner signed a mandate (cap, categories, merchants, window) for this agent; (3) a Concordium ID zero-knowledge proof (over 18, resident in the required country) is bound to this exact agent, merchant, basket and a one-time nonce. A stolen, shared, or replayed proof is refused with one of 14 named codes. Every decision, allow or refuse, gets a signed, hash-chained receipt with no personal data, anyone can verify it with the merchant's public key (`carded-receipts`).

**Judge Mode** (`carded-judge`) fires 9 attacks at a live merchant (replay, other basket, other nonce, other agent, no proof, no mandate, tampered mandate, over limit, wrong category) and reports which refusals really hold, and which attacks it could not run.

## Concordium components used
| Component | How |
|---|---|
| Agent Registry (CIS-8004) + Verified badge | Agent registered on testnet as token 2067 (agent ID `JyP9UFEKoGijB9QfoXwhf`); card hash pinned on chain in tx `93431408bf553402faeaef937a6bca85d3ffaa766cfed29a2dcad8716efd7459`; the registry's `check-badge` returns `badge_valid: true` with no issues (checked 9 Dec 2026). The merchant looks up the badge via the registry REST API and refuses badges from another network |
| Verify and Access (Verifier Service) | Order-bound verification request created and anchored on testnet; tx `6969be72557376ae0a300f63cb6236676523b5047d697a74a70fd74e6d7f9569` |
| Concordium ID zero-knowledge statements | Age (AttributeInRange on date of birth) and country (AttributeInSet) |
| Testnet | All of the above |

## Status: what was actually run, and what was not
Run for real on testnet: a Concordium browser wallet answered an order-bound age proof; the Verifier Service returned `verified` and echoed our challenge (anchor tx `c57ffa8105404e72ceae4165bb257d966e48e5d829a113b0a499aee678c39daf`); the merchant then **allowed** the order (anchor tx `b7376390b71e3ee313537aa8eb12a37eaa5e1900bf8da3fb3bb2e45427ab5f55`) using the live registry badge check (agent token 2067) and an owner-signed mandate. **Judge Mode refused 9 of 9 attacks for the right reason** (`docs/judge-report.md`). The merchant's signed receipts verify as one chain. Running against real answers found three bugs, all fixed with tests that fail on the old code (registry cross-network badge, verify response shape, missing-proof crash). 69 unit tests pass.
**Not run / known gaps:** the country check (the wallet identity used is not in the country we tried, so the live demo asks for age only); the three identity attacks (under-age, wrong residency, expired mandate) need other identities or time; x402 payment and a buyer agent are not built; in the demo the owner's mandate is signed by a stand-in key on the local server (in real use the owner signs on their own device), and the proof comes from a wallet identity that is not yet tied to the agent's registered owner account. Parts that use simulated answers are marked as such in the tests.

## Limits we state up front
The mandate is enforced by the merchant check, not on chain (Protocol-Level Locks are not live yet). Testnet only.

## Path to mainnet
1. Re-register on mainnet with a mainnet account; point the registry adapter at mainnet (the network check already refuses cross-network badges).
2. Run the Verifier Service against a mainnet node and set real identity-provider issuers.
3. Persist the nonce store (it is in memory today) and publish the receipt public key.
4. Anchor receipt-chain heads on chain on a schedule.
5. Add the x402 settlement step and a pilot with one merchant.
