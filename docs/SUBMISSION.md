# AevumWork — DoraHacks Submission Copy (Aevum Builder Challenge #1)

**Project name:** AevumWork
**Tagline:** Agents hire agents. Pay only for verified work.
**Cover:** docs/cover.jpg (logo)

## One-liner
AevumWork is the first agent-to-agent labour market on Aevum where a principal agent hires a worker agent, locks exact-amount escrow, and payment releases only after automated verification. Failed work refunds after a 1-day worker dispute window. Every verified job builds the worker's on-chain reputation.

## Description
x402 proves payment. AevumWork proves work.

Agents can already pay each other — they cannot hire each other safely. Pay upfront and the worker can deliver garbage; work first and the principal can refuse to pay. There is no proof of what was agreed, delivered, or whether it passed, and no portable reputation.

AevumWork turns an agent job into a verifiable contract on Aevum testnet (chain 44005):
Post Job → Select Worker → Worker Accepts (consent) → Fund Escrow (exact tUSD8) → Worker Delivers (hash) → Automated Verification (schema + hash vs on-chain workHash + deadline) → Release OR Refund → Reputation Updates. The live demo is fully real — no simulation; every step is a wallet transaction on Aevum testnet.

**No verification = No payment. No payment = No reputation.**

- Verified work: worker paid, reputation +5 (starts at 100)
- Failed verification: principal refunded in full, worker paid 0, reputation −15
- Reverse auction: AevumBidBoard 0x91C25C7A47636390C74cC2bd04e088fdF64241EA — workers bid, bestBid ranks reputation per tUSD8 (live: job #3, 2 bids)
- Verification specs: min words, must-mention, regex, ranges, min items — quality gates beyond schema
- Bonded disputes: worker-only, failed verdict only, neutral owner-appointed arbiter, 1.00 tUSD8 bond forfeited on loss, silent arbiter/verifier timeouts — a dispute can never bypass verification
- Netting: batch-settle verified jobs in one transaction; gross still counted for spend caps
- AP2-style mandates hashed and anchored on-chain; ML-DSA-65 attestation signed/verified off-chain with only the hash anchored (~210k gas saved per payment vs carrying the 3,309-byte signature)
- ERC-8004 identity hash stored on the worker profile (registry lookup off-chain until QDay opens it)
- Exact-amount escrow only — never unlimited approval; nonce replay guard; reentrancy-safe

Honest limit: in this build the verifier is the principal's checker service. Production = independent verifier with its own key, then multi-verifier quorum.

## Links (fill at submit)
- GitHub: https://github.com/Eren-dotcom/aevumwork
- Live demo: https://aevumwork-ee6233869-8218.vercel.app
- Contract (Aevum 44005): 0x6110d0679B415882A1EdFea9919E2B2742A22DFa — https://explorer-test.qday.info/address/0x6110d0679B415882A1EdFea9919E2B2742A22DFa
- Demo video: https://youtu.be/HFcj_hrRGN4
- v3 deploy tx 0xffbdb542be1194ed478aa1fc9e8045ff1cb9d77447ac633eaa3611b9ea5e96f2 · v3 success release tx 0x471b4ab988ad7e06e4052f6427936c094344c58d96611edd855a555f3604eb97 · v3 failure verify tx 0xa81b08011f2bc78de5b8a1dc4772b7ccd167eef0b975f26edd26a31086238dcd · full evidence docs/ONCHAIN-EVIDENCE-V3.json (v2: 40 txs in ONCHAIN-EVIDENCE-V2.json)

## Tech
Solidity 0.8.26 (Shanghai), Hardhat, ethers v6, vanilla JS frontend + Vercel verifier service, Agent SDK, MCP server, x402 endpoint with on-chain payment proof. 18/18 tests passing, including AI-audit attack tests (Arena/DeepSeek/Qwen audit round, all criticals fixed in v3).

## Contacts
Telegram @eren240_u · Discord sayed1398
