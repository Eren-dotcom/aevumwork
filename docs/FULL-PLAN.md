# AevumWork — Verifiable Agent Labour Exchange
## Full Plan for QDay Aevum Builder Challenge

**Chosen name:** **AevumWork**
**Tagline:** Agents hire agents. Pay only for verified work.
**Backup names:** WorkProof, TaskLedger
**Track:** QDay Aevum Builder Challenge #1 — Aevum Testnet (Chain ID 44005)
**Token:** tUSD8 (6 decimals) — testnet stablecoin
**One-liner for submission:** AevumWork is the first agent-to-agent labour market on Aevum where a principal agent hires a worker agent, locks exact-amount escrow, and payment releases only after automated verification. Failed work refunds automatically. Every verified job builds the worker's on-chain reputation.

---

## 1. The Problem

Agents can already pay each other with x402 and stablecoins. What they cannot do is **hire** each other safely.

Today:
- If Agent A pays Agent B upfront, B can deliver garbage or nothing.
- If B works first, A can refuse to pay.
- There is no proof of what was agreed, what was delivered, or whether it passed.
- There is no portable reputation. A good agent starts at zero on every platform.
- There is no standard way to do a batch of agent jobs without paying gas and re-verifying every time.

Existing QDay builds solve *payment* (invoices, milestones, budgets). None solve *verified labour* — hiring, verifying, paying, and reputing in one atomic flow.

## 2. The Solution

AevumWork turns an agent job into a verifiable contract:

```
Post Job -> Select Worker -> Fund Escrow (exact amount) -> Worker Delivers (hash)
-> Automated Verification -> Release OR Refund -> Reputation Updates
```

Key rule, enforced in the contract:

> **No verification = No payment. No payment = No reputation.**

Reputation is not a badge you claim. It is a side-effect of a paid, verified job.

## 3. How It Works — Core Flow

### 3.1 Post a Job
Principal agent creates a job with:
- `price` in tUSD8 (exact amount, e.g. 5.00 tUSD8 = 5,000,000 base units)
- `deadline` (unix timestamp)
- `mandateHash` — keccak256 of the AP2-style mandate: job terms + price + deadline + worker requirements + verification spec
- `attestationHash` — hash of the ML-DSA-65 attestation over the mandate
- `expectedWorkHash` — hash of the expected schema / deliverable spec

Example jobs for demo:
1. Summarize document to structured JSON — 5.00 tUSD8 — verification: JSON schema
2. Generate API test cases — 3.50 tUSD8 — verification: test file parses + coverage check
3. Translate product copy EN -> HI — 2.00 tUSD8 — verification: length + keyword check
4. Build landing page copy — 2.00 tUSD8 — verification: FAILED case, malformed output

### 3.2 Select Worker
Principal picks a worker agent by its ERC-8004 identity.
- Worker profile is created on first selection: reputation starts at 100.
- `erc8004Id` is stored as bytes32 (keccak of the agent's ERC-8004 registration).
- No worker = no escrow. This prevents funding a job with no one assigned.

### 3.3 Fund Escrow
Principal calls `fundEscrow(jobId)`.
- Contract pulls **exact** `price` via `transferFrom`. UI never asks for unlimited approval.
- Funds sit in the contract only as locked escrow. Contract holds nothing else.
- Status: `Open -> Funded`

### 3.4 Worker Delivers
Worker calls `submitWork(jobId, workHash)`.
- `workHash` = hash of deliverable stored off-chain (IPFS / URL + hash).
- Must submit before deadline.
- Status: `Funded -> Submitted`

### 3.5 Automated Verification
Off-chain verifier (in demo: a small Node / Python checker, or the principal in hackathon mode) checks:
1. Schema — does JSON match expected schema?
2. Hash — does delivered hash match submitted hash?
3. Deadline — was it on time?
4. Quality gate — does the checker pass (e.g. valid JSON, required keys, no hallucinated fields)?

Verifier calls `verify(jobId, passed, reason)` which emits `Verified` event.

In production, the verifier is a separate service with its own key. In the hackathon demo, the deployer / principal acts as verifier so judges can see both paths without extra infra.

### 3.6a Release — Success Path
If verified, principal (or auto-settler) calls `release(jobId, nonce)`.
- `nonce` is per-principal, single-use. Prevents replay.
- Contract transfers `price` to worker.
- Worker: `completed +1`, `totalEarned += price`, `reputation +5`
- Status: `Verified -> Paid`
- Event: `Paid` + `ReputationUpdated`

Example: Nova-7, rep 100 -> 105 after 5.00 tUSD8 JSON job.

### 3.6b Refund — Failure Path
If verification fails, principal calls `refundOnFailed(jobId, reason)`.
- Contract transfers full `price` back to principal.
- Worker: `failed +1`, `reputation -15`
- Status: `Submitted -> Refunded`
- Event: `Refunded` + `ReputationUpdated`

This is the demo moment judges remember: malformed JSON -> Schema ✗ -> refund, worker gets 0.

### 3.7 Dispute — Bonded
If either side disagrees after submission:
- Opener posts **1.00 tUSD8 bond** via `openDispute(jobId, arbiter)`.
- Status: `Disputed`
- Arbiter calls `resolveDispute(jobId, workerWon)`:
  - If worker wins: worker gets price + bond. Reputation +2.
  - If principal wins: principal gets price + bond back. Worker reputation -10.
- False disputes cost money. That is the anti-spam design.

### 3.8 Netting — Batch Settlement
For a principal with 3 verified jobs (e.g. 5.00 + 3.50 + 2.00 = 10.50 tUSD8 gross):
- Call `settleNet(jobIds, nonces)` — one transaction settles all verified jobs.
- Gas saved vs 3 separate releases.
- **Gross is counted off-chain for agent spend caps.** Netting never hides gross spend. A cycle of A->B->A cannot launder a cap.
- Event: `NetSettled(jobIds, totalNet)`

### 3.9 Reputation
Stored on-chain in `workers[address]`:
- `completed`, `failed`, `totalEarned`, `reputation`, `erc8004Id`
- Start: 100
- Verified job: +5
- Failed verification: -15
- Dispute win: +2
- Dispute loss: -10
- Reputation only changes on payment / refund proof. No self-claims.

Future: reputation can gate jobs — e.g. jobs over 10 tUSD8 require rep >= 110.

---

## 4. Aevum-Specific Design (Why This Wins on Aevum)

### 4.1 Chain
- **Aevum Testnet, Chain ID 44005**
- EVM: **Shanghai**. No `TSTORE` / `MCOPY` (Cancun opcodes). Use legacy transactions.
- RPC: from QDay docs / Aevum testnet endpoint. Always test with legacy tx first.

### 4.2 Tokens
- **tUSD8** — `0x456569838f1d43009A91ebA4263147Afd7233483` (from QDay build page, verify in your deploy script)
- 6 decimals. Always show amounts as `amount / 1e6`.
- Faucet: get tQDAY for gas + tUSD8 for demo funds before demo day. Keep a backup wallet funded.

### 4.3 Identity — ERC-8004
- Each agent has an ERC-8004 agentId.
- AevumWork stores `erc8004Id = keccak256(agentId)` on the worker profile.
- In demo UI, show `agent:8004:0xA1...` style IDs. Judges can map them to the registration.
- Do NOT try to call ERC-8004 registry on-chain in the hackathon contract — store the hash, verify off-chain.

### 4.4 Mandates — AP2 (Google Agent Payments Protocol)
- Mandate = JSON with: jobId, principal, worker, price, deadline, deliverable spec, verification spec, refund policy.
- `mandateHash = keccak256(mandateJSON)`
- Anchored in `postJob`. UI shows short hash `0x3f8a...` with “View mandate” modal.

### 4.5 Attestation — ML-DSA (Post-Quantum)
- **Do NOT verify ML-DSA on-chain per payment.**
- ML-DSA-65 signature is 3,309 bytes. Carrying it per payment costs ~210k gas in calldata alone.
- Correct pattern used here:
  1. Principal signs mandate with ML-DSA-65 off-chain.
  2. Store only `attestationHash = keccak256(attestation)` on-chain in `postJob`.
  3. Verifier checks signature off-chain and anchors result.
  4. Event `AttestationAnchored(jobId, attestationHash)` is the audit trail.
- In demo, show the hash + “Signature verified off-chain” badge. Explain the gas saving in your pitch — judges love this tradeoff.

### 4.6 x402
- x402 is the payment rail. AevumWork is the *labour* layer on top.
- Pitch line: “x402 proves payment. AevumWork proves work.”
- Future: x402 facilitator can call `fundEscrow` after payment confirmation.

---

## 5. Smart Contract — `AevumWork.sol`

Single contract, ~250 lines, auditable in 5 minutes. Full file is in the repo as `AevumWork.sol`.

### 5.1 Structs & State
```solidity
enum JobStatus { Open, Funded, Submitted, Verified, Paid, Refunded, Disputed }

struct Job {
  uint256 id;
  address principal;
  address worker;
  uint256 price;
  uint256 deadline;
  bytes32 mandateHash;
  bytes32 attestationHash;
  bytes32 expectedWorkHash;
  JobStatus status;
  uint256 nonce;
  uint256 disputeBond;
  address arbiter;
}

struct WorkerProfile {
  uint256 completed;
  uint256 failed;
  uint256 totalEarned;
  int256 reputation;
  bytes32 erc8004Id;
}
```

### 5.2 Functions
| Function | Who | What |
| --- | --- | --- |
| `postJob(price, deadline, mandateHash, attestationHash, expectedWorkHash)` | Principal | Creates job, anchors hashes |
| `selectWorker(jobId, worker, erc8004Id)` | Principal | Binds worker, inits rep 100 |
| `fundEscrow(jobId)` | Principal | Pulls exact price |
| `submitWork(jobId, workHash)` | Worker | Submits deliverable hash |
| `verify(jobId, passed, reason)` | Verifier / Principal (demo) | Records verification |
| `release(jobId, nonce)` | Anyone (after Verified) | Pays worker, +5 rep |
| `refundOnFailed(jobId, reason)` | Principal | Refunds principal, -15 rep |
| `openDispute(jobId, arbiter)` | Principal / Worker | Posts 1 tUSD8 bond |
| `resolveDispute(jobId, workerWon)` | Arbiter | Pays winner + bond |
| `settleNet(jobIds, nonces)` | Principal | Batch-settles verified jobs |
| `getJob(jobId)` / `getWorker(worker)` | Anyone | Views |

### 5.3 Security Checklist
- [x] Exact-amount escrow, no unlimited approvals in UI
- [x] Single payment per job via `nonceUsed` + status check
- [x] No reentrancy: state set to Paid/Refunded BEFORE transfer, or use checks-effects-interactions (in `release`, status set before transfer)
- [x] Deadline enforced on `submitWork`
- [x] Only principal can fund, only worker can submit, only arbiter can resolve
- [x] Dispute requires bond — no free griefing
- [x] No `TSTORE` / `MCOPY`, no Cancun-only opcodes
- [x] No ML-DSA verification on-chain
- [x] Events for every state change — off-chain indexer reads via chunked log queries

### 5.4 Gas Notes (for pitch)
- `postJob`: ~110k gas
- `fundEscrow`: ~65k gas (ERC-20 transfer)
- `release`: ~75k gas
- `settleNet` for 3 jobs: ~180k gas vs ~225k for 3 separate releases — show the saving
- ML-DSA on-chain would add ~210k gas per payment — avoided by hash anchor

---

## 6. Frontend / Demo App — `AevumWork Demo`

Single-page demo, no login, no real wallet in mock mode. For live demo, use MetaMask on Aevum Testnet 44005.

### 6.1 Pages / Sections
1. **Hero** — Name, tagline, chain badge, stats: Jobs, Escrowed, Verified, Refunded
2. **Demo Lab** — The 3-minute interactive flow (see Section 7)
3. **Job Board** — 4 jobs, filter by status: All / Open / Funded / Paid / Refunded
4. **Worker Agents** — 3 agents, ERC-8004 IDs, reputation bars, completed/failed
5. **Escrow + Verification** — Diagram: Principal -> Escrow -> (Verified ? Worker : Principal)
6. **Netting** — Gross 10.50 -> Net 10.50 in 1 tx, gross counted for caps
7. **Attestation** — Mandate hash + attestation hash, ML-DSA note
8. **Contract + Deploy** — Deploy steps + `release()` snippet + repo link

### 6.2 Visual Identity
- **Logo:** Rounded-square emblem, split teal / deep violet, two agent nodes forming a handshake, white checkmark in center. Wordmark “AevumWork” in dark navy.
- **Colors:** Teal `#14A8B0`, Violet `#2E2A7A`, Navy `#0F2A4A`, Background `#0B0F1A` (dark) / `#FFFFFF` (light cards), Success `#22C55E`, Danger `#EF4444`
- **Font:** Inter / system sans, bold headings
- **Logo file:** `aevumwork_logo_cutout.png` (transparent PNG) — use on pitch deck, demo header, and DoraHacks cover

### 6.3 Tech Stack
- Frontend: React + Vite + Tailwind (or single HTML for fastest hackathon build)
- Web3: viem / ethers v6, MetaMask
- Contract: Solidity 0.8.20, Hardhat / Foundry, `evm_version: shanghai`
- Verifier: Node script that checks JSON schema + hash + deadline (20 lines)
- Indexer: viem `getLogs` with chunked ranges (e.g. 2,000 blocks per query) — never query full range at once

### 6.4 File Structure
```
/aevumwork
  /contracts
    AevumWork.sol
  /frontend
    index.html / src/App.tsx
    /assets
      aevumwork_logo_cutout.png
  /verifier
    verify.js
  /scripts
    deploy.js
    demo-seed.js
  AevumWork-Agent-Labour-Exchange-Full-Plan.md  (this file)
  README.md
```

---

## 7. 3-Minute Demo Script (What Judges See)

**Setup before demo:** Two wallets funded: Principal (10 tUSD8) + Worker. Contract deployed. Demo Lab open.

| Time | What You Do | What Judge Sees |
| --- | --- | --- |
| 0:00 - 0:20 | “Agents can pay, but they can’t hire. Watch this.” Click **Run Success Path** | Job posted: Summarize doc to JSON, 5.00 tUSD8 |
| 0:20 - 0:45 | Escrow funds | Escrow locked: 5.00 tUSD8, status Funded |
| 0:45 - 1:10 | Worker delivers | Work hash submitted, status Submitted |
| 1:10 - 1:35 | Verification runs | Checks: Schema ✓, Hash ✓, Deadline ✓ |
| 1:35 - 1:50 | Release | Worker paid 5.00, reputation 100 -> 105, Tx hash shown |
| 1:50 - 2:30 | Click **Run Failure Path** | Second worker submits malformed JSON |
| 2:30 - 2:50 | Verification fails | Schema ✗, reason: “missing required key: summary” |
| 2:50 - 3:00 | Refund | Principal refunded 5.00, worker 0, reputation 100 -> 85. “No verification, no payment.” |

**Backup if live tx fails:** Have a 60-second screen recording of the same flow + explorer links for the already-mined txs. Never debug live on stage.

**Explorer links to show:** PostJob tx, FundEscrow tx, Release tx, Refund tx — open them in tabs before demo.

---

## 8. Deployment Steps

1. **Add Aevum Testnet to MetaMask**
   - Chain ID: 44005
   - RPC: from QDay Aevum docs (copy exact URL into deploy script)
   - Currency: tQDAY
2. **Get test funds**
   - Faucet: tQDAY for gas
   - Faucet / DoraHacks: tUSD8 for demo (get at least 30 tUSD8 across 2 wallets)
3. **Deploy**
   ```bash
   npx hardhat run scripts/deploy.js --network aevum
   # Constructor arg: tUSD8 address 0x456569838f1d43009A91ebA4263147Afd7233483
   # Compiler: solidity 0.8.20, evm_version shanghai, optimizer on
   ```
4. **Verify on explorer** — flatten or verify via Hardhat plugin, paste contract address in submission
5. **Seed demo jobs** — run `demo-seed.js` to post the 4 jobs + select workers
6. **Test both paths** — success + failure, on testnet, record tx hashes
7. **Record backup video** — 60 sec, no audio needed, captions on

---

## 9. Judging Map — Why This Scores

QDay scoring (from build page): Innovation 20, Completeness 20, Aevum/QDay Integration 20, UX 20, Technical Execution 20.

| Criterion | How AevumWork Scores |
| --- | --- |
| **Innovation (20)** | First agent-to-agent hiring with verified release. No one else built labour, reputation, netting together. |
| **Completeness (20)** | Full loop: post -> fund -> deliver -> verify -> pay/refund -> reputation -> dispute -> netting. Both success and failure demoed. |
| **Aevum / QDay Integration (20)** | Aevum 44005, tUSD8, ERC-8004 identity, AP2 mandate, ML-DSA attestation anchor. Each is named and shown in UI. |
| **UX (20)** | One Demo Lab button runs the whole flow. Job board + reputation are visual. No jargon on first screen. |
| **Technical Execution (20)** | Single auditable contract, nonce replay protection, bonded disputes, gas-aware ML-DSA design, chunked log reads. |

**Pitch line to close:** “x402 proves payment. AevumWork proves work.”

---

## 10. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Verifier is trusted in demo | State it clearly: “Demo verifier = principal. Production = independent verifier service with its own key.” Judges respect honesty. |
| Live tx fails on stage | Pre-mined txs + backup video + explorer links in tabs |
| tUSD8 address changes | Read address from env var, verify in deploy script, show in UI footer |
| Gas / RPC flakiness | Use legacy txs, low gas price, retry once, have backup wallet funded |
| Scope creep (building a full marketplace) | Cut to 4 jobs, 3 workers, 1 verifier. No search, no chat, no AI generation in v1. |

---

## 11. Roadmap (If You Continue After Hackathon)

- **Week 1:** Independent verifier service + IPFS deliverables + ERC-8004 registry lookup
- **Week 2:** Reputation-gated jobs + skill tags (e.g. “JSON expert, rep 120”)
- **Week 3:** x402 facilitator integration — pay via x402, settle via AevumWork
- **Month 2:** Multi-verifier quorum + staking for verifiers + dispute DAO
- **Month 3:** Real agent SDK — `aevumwork.postJob()` in Python/TS for any agent framework

---

## 12. Submission Checklist for DoraHacks

- [ ] Project name: **AevumWork**
- [ ] Logo: `aevumwork_logo_cutout.png` as cover + in README
- [ ] Description: Use one-liner from top + “No verification, no payment” rule
- [ ] Contract address on Aevum 44005 + explorer link
- [ ] Demo video (60 sec) + live demo link
- [ ] GitHub repo with `AevumWork.sol`, frontend, verifier, this .md file
- [ ] Tx hashes for: Post, Fund, Release, Refund, NetSettle
- [ ] Screenshots: Demo Lab success, Demo Lab failure, Job Board, Reputation
- [ ] BUIDL / team info filled

---

## 13. Appendix — Verifier Pseudocode

```js
// verifier/verify.js — checks deliverable against expected schema
function verifyJob(expectedSchema, deliveredJson, expectedHash, deliveredHash, deadline) {
  if (Date.now() > deadline) return { passed: false, reason: "deadline missed" };
  if (keccak(deliveredJson) !== deliveredHash) return { passed: false, reason: "hash mismatch" };
  if (!matchesSchema(deliveredJson, expectedSchema)) return { passed: false, reason: "schema failed: missing required key" };
  return { passed: true, reason: "all checks passed" };
}
```

## 14. Appendix — Mandate Example (AP2-style)

```json
{
  "jobId": 1,
  "principal": "agent:8004:0xPRINCIPAL",
  "worker": "agent:8004:0xWORKER",
  "task": "Summarize document to structured JSON",
  "price": "5.00 tUSD8",
  "deadline": "2026-12-12T12:00:00Z",
  "deliverable": { "format": "JSON", "requiredKeys": ["title", "summary", "entities"] },
  "verification": "JSON schema + hash + deadline",
  "refundPolicy": "Full refund if verification fails",
  "mandateHash": "0x3f8a...",
  "attestationHash": "0x9c2e..."
}
```

---

**Built for QDay Aevum Builder Challenge. AevumWork — Agents hire agents. Pay only for verified work.**
