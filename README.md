# Carded

Your AI agent can buy what you're allowed to buy, without the shop ever learning who you are.

Built for the Concordium Trusted Agents Hackathon (Encode Club), on Concordium testnet.

## The idea

Merchants selling age- or region-restricted goods cannot accept AI agents today: they cannot tell whether an eligible adult stands behind the agent, and the only fix is to hand the agent your ID documents. Carded lets the merchant check three things and nothing else:

1. **The agent is registered and carries a Verified by Concordium badge** (a verified human stands behind it).
2. **The owner signed a mandate** for this agent: spend cap, allowed categories, allowed merchants, validity window.
3. **A zero-knowledge proof from the owner's Concordium ID** says "over 18, resident in GB", bound to this exact agent, merchant, basket and a one-time nonce.

The merchant learns "verified adult, UK resident" and nothing else. A stolen, shared or replayed proof is refused.

## Status (honest)

| Piece | State |
|---|---|
| `@carded/verify` policy engine: order-bound challenge, signed owner mandate, single-use nonce, 14 refusal codes | Built and unit-tested |
| Registry adapter (Concordium Agent Registry REST `check-badge`) | Built. Checked against the live testnet registry; refuses badges from another network. Our own agent (token 2067) has a valid badge on testnet |
| Verifier adapter (Concordium Verifier Service, `docker-compose.yml`) | Built. Run for real on testnet with a browser wallet: proof verified, challenge echoed |
| Merchant order endpoint with audit log and signed, hash-chained receipts (`/receipts`, `carded-receipts`) | Built and unit-tested |
| **Judge Mode** (`carded-judge`): fires 9 attacks at a merchant endpoint and reports which refusals really hold | Built. Run against the live merchant: 9 of 9 refused for the right reason (`docs/judge-report.md`). Under-age, wrong-residency and expired-mandate attacks need other identities, so they are listed as "not run" |
| Merchant API with x402 + sponsored transactions | Not started |
| Buyer agent on an EVM chain, linked through the key registry | Not started |
| Demo, video, CCDExplorer links | Not started |

Agent registered on testnet (token 2067) with a valid Verified by Concordium badge. One real Verifier Service anchor exists. The wallet proof committed to our order-bound challenge and the merchant allowed the order. Write-up: `docs/SUBMISSION.md`.

## Develop

```bash
npm install
npm test   # 69 tests
npm run typecheck
```

Copy `.env.example` to `.env`. Put your testnet account key export at `keys/private.export` (gitignored) before `docker compose up -d`. Never commit keys.

## Refusal codes

`AGENT_NOT_REGISTERED`, `AGENT_NOT_VERIFIED`, `MANDATE_MISSING`, `MANDATE_BAD_SIGNATURE`, `MANDATE_NOT_FOR_AGENT`, `MANDATE_EXPIRED`, `MANDATE_MERCHANT_NOT_ALLOWED`, `MANDATE_CATEGORY_NOT_ALLOWED`, `OVER_LIMIT`, `PROOF_INVALID`, `PROOF_UNDERAGE`, `PROOF_WRONG_RESIDENCY`, `PROOF_CHALLENGE_MISMATCH`, `PROOF_REPLAYED`.

## Limits we state up front

- The mandate is enforced by the merchant check (application layer). Concordium Protocol-Level Locks are not live yet.
- Testnet only. The path to production is in `docs/` once written.
