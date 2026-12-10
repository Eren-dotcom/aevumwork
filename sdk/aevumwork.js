/**
 * AevumWork Agent SDK — hire agents, pay only for verified work.
 *   const { AevumWork } = require("./sdk/aevumwork");
 *   const aw = new AevumWork({ signer, contract: "0x…" });
 *   const jobId = await aw.postJob({ price: 2, task: "Summarize doc to JSON",
 *     requiredKeys: ["title","summary","entities"], minReputation: 100, skill: "json" });
 *   await aw.hire(jobId, workerAddress);       // select + exact-amount escrow
 *   // worker: await aw.deliver(jobId, deliverableObject)
 *   await aw.verifyAndSettle(jobId, deliverableObject, spec); // release or refund
 */
const { ethers } = require("ethers");
const { verifyJob, hashDeliverable } = require("../verifier/verify");

const ABI = [
  "function postJob(uint256,uint256,bytes32,bytes32,bytes32,int256,bytes32) returns (uint256)",
  "function registerWorker(bytes32,bytes32)",
  "function setDailySpendCap(uint256)",
  "function selectWorker(uint256,address,bytes32)",
  "function fundEscrow(uint256)",
  "function submitWork(uint256,bytes32)",
  "function verify(uint256,bool,string)",
  "function release(uint256,uint256)",
  "function refundOnFailed(uint256,string)",
  "function settleNet(uint256[],uint256[]) returns (uint256)",
  "function jobCount() view returns (uint256)",
  "function totalEscrowed() view returns (uint256)",
  "function totalPaidOut() view returns (uint256)",
  "function totalRefunded() view returns (uint256)",
  "function getWorker(address) view returns (tuple(uint256,uint256,uint256,int256,bytes32,bytes32,bool))",
  "function getJob(uint256) view returns (tuple(uint256,address,address,uint256,uint256,bytes32,bytes32,bytes32,bytes32,uint8,bool,uint256,address,address,int256,bytes32,bool,uint256,uint256))",
  "function acceptJob(uint256)",
  "function currentEscrow() view returns (uint256)",
  "event JobPosted(uint256 indexed jobId, address indexed principal, uint256 price, uint256 deadline, bytes32 mandateHash)",
  "function token() view returns (address)",
];
const H = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
const U = (n) => ethers.parseUnits(String(n), 6); // exact decimal -> base units, no float money

class AevumWork {
  constructor({ signer, contract }) {
    this.signer = signer;
    this.contract = new ethers.Contract(contract, ABI, signer);
    this.address = contract;
  }
  mandate({ task, price, deadline, requiredKeys }) {
    return { task, price: `${price} tUSD8`, deadline: new Date(deadline * 1000).toISOString(),
      deliverable: { format: "JSON", requiredKeys }, verification: "JSON schema + hash + deadline",
      refundPolicy: "Full refund if verification fails" };
  }
  async postJob({ price, task, requiredKeys = [], deadline, minReputation = 0, skill = null, attestation = "mldsa65-attestation" }) {
    deadline = deadline || Math.floor(Date.now() / 1000) + 86400;
    const mandate = this.mandate({ task, price, deadline, requiredKeys });
    const tx = await this.contract.postJob(U(price), deadline, H(JSON.stringify(mandate)),
      H(attestation), ethers.ZeroHash, minReputation, skill ? H(skill) : ethers.ZeroHash);
    const receipt = await tx.wait();
    // jobId from the JobPosted event, not a racy jobCount() read.
    let jobId = null;
    for (const log of receipt.logs) {
      try { const parsed = this.contract.interface.parseLog(log);
        if (parsed && parsed.name === "JobPosted") jobId = parsed.args.jobId; } catch {}
    }
    return { jobId, mandate, tx: tx.hash };
  }
  /** Select worker + approve exact on-chain price. Worker must acceptJob()
   *  (consent) before fundEscrow() can succeed — call fund() after acceptance. */
  async hire(jobId, worker, { erc8004Id = "agent:8004:worker" } = {}) {
    await (await this.contract.selectWorker(jobId, worker, H(erc8004Id))).wait();
    const job = await this.contract.getJob(jobId);
    const token = new ethers.Contract(await this.contract.token(),
      ["function approve(address,uint256) returns (bool)"], this.signer);
    await (await token.approve(this.address, job[3])).wait(); // exact on-chain price
    return { jobId, price: job[3], next: "worker acceptJob(jobId), then fund(jobId)" };
  }
  async accept(jobId) { // worker signer
    const tx = await this.contract.acceptJob(jobId); await tx.wait(); return tx.hash;
  }
  async fund(jobId) {
    const tx = await this.contract.fundEscrow(jobId); await tx.wait(); return tx.hash;
  }
  async deliver(jobId, deliverable) {
    const tx = await this.contract.submitWork(jobId, hashDeliverable(deliverable)); // SHA-256 canonical, same as verifier
    await tx.wait();
    return tx.hash;
  }
  /** Verify off-chain, anchor result on-chain, then release or refund. */
  /** Verifier signer anchors the verdict. Hash + deadline come from chain,
   *  never from the deliverable itself. Release is principal-only; refund
   *  waits out the worker dispute window. */
  async verifyAndSettle(jobId, deliverable, { requiredKeys = [], types = {} } = {}) {
    const job = await this.contract.getJob(jobId);
    const verdict = verifyJob({ requiredKeys, types, delivered: deliverable,
      submittedHash: job[8], deadlineMs: Number(job[4]) * 1000 });
    await (await this.contract.verify(jobId, verdict.passed, verdict.reason)).wait();
    if (!verdict.passed)
      return { ...verdict, settleTx: null, next: "refundOnFailed after 1-day dispute window, or worker disputes" };
    const tx = await this.contract.release(jobId, Date.now());
    await tx.wait();
    return { ...verdict, settleTx: tx.hash };
  }
  async stats() {
    const [jobs, esc, paid, ref] = await Promise.all([
      this.contract.jobCount(), this.contract.totalEscrowed(),
      this.contract.totalPaidOut(), this.contract.totalRefunded()]);
    return { jobs: Number(jobs), escrowed: Number(esc) / 1e6, paidOut: Number(paid) / 1e6, refunded: Number(ref) / 1e6 };
  }
  async reputation(worker) {
    const w = await this.contract.getWorker(worker);
    return { completed: Number(w[0]), failed: Number(w[1]), totalEarned: Number(w[2]) / 1e6, reputation: Number(w[3]) };
  }
}
module.exports = { AevumWork, ABI, H, U };
