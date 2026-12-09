# Judge Mode: live run

Run on 9 Dec 2026 against a locally running merchant (`carded-serve`, DEMO=1, age 18+ only, no country rule) using the real testnet Verifier Service, the real Agent Registry (agent token 2067) and a proof made by a Concordium browser wallet. The baseline request was one real, unused proof; each attack changes a copy of it. The stand-in owner key that signed the mandate is a demo key held by the local server.

Endpoint: http://localhost:3000/orders
Baseline: accepted, as it must be

| Attack | What it does | Result |
|---|---|---|
| replay | Send the exact same accepted request a second time | REFUSED: PROOF_REPLAYED |
| other-basket | Reuse the proof for a different basket (order hash changed) | REFUSED: PROOF_CHALLENGE_MISMATCH |
| other-nonce | Reuse the proof with a fresh nonce | REFUSED: PROOF_CHALLENGE_MISMATCH |
| other-agent | Present the proof as a different agent | REFUSED: AGENT_NOT_REGISTERED |
| no-proof | Send no proof at all | REFUSED: PROOF_INVALID |
| no-mandate | Send no owner mandate | REFUSED: MANDATE_MISSING |
| tampered-mandate | Raise the spend limit inside the signed mandate | REFUSED: MANDATE_BAD_SIGNATURE |
| over-limit | Order far more than the mandate allows | REFUSED: OVER_LIMIT |
| wrong-category | Order something outside the mandate categories | REFUSED: MANDATE_CATEGORY_NOT_ALLOWED |

**9 of 9 attacks refused for the right reason.**

Not run (cannot be made by changing a request, so they are not counted as passed):
- under-age owner: needs a baseline from an identity below the age limit
- wrong residency: needs a baseline from an identity in another country
- expired mandate: needs a baseline whose mandate has expired
