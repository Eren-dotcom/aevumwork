const { ethers } = require("hardhat");
const fs = require("fs");
const { verifyJob, hashDeliverable } = require("../verifier/verify");
/** Advanced live demo on Aevum testnet: skill registration, spend cap,
 *  reputation+skill gated success, failure refund, netting, bonded dispute. */
const H = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
const U = (n) => BigInt(Math.round(n * 1e6));
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const SPEC = { requiredKeys: ["title", "summary", "entities"], types: { title: "string", summary: "string", entities: "array" } };

async function main() {
  const [principal] = await ethers.getSigners();
  const dep = JSON.parse(fs.readFileSync("deployment.json", "utf8"));
  const work = await ethers.getContractAt("AevumWork", dep.contract, principal);
  const token = new ethers.Contract(TUSD8, ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"], principal);
  const ev = { contract: dep.contract, deployTx: dep.deployTx, txs: {} };
  const rec = async (label, tx) => { const r = await tx.wait(); ev.txs[label] = tx.hash; console.log(label, tx.hash, "gas", r.gasUsed.toString()); };
  const worker = ethers.Wallet.createRandom().connect(ethers.provider);
  const arbiter = ethers.Wallet.createRandom().connect(ethers.provider);
  console.log("Principal", principal.address, "tUSD8", Number(await token.balanceOf(principal.address)) / 1e6);
  console.log("Worker Nova-7", worker.address, "| Arbiter", arbiter.address);
  await rec("fundWorkerGas", await principal.sendTransaction({ to: worker.address, value: ethers.parseEther("0.05") }));
  await rec("fundArbiterGas", await principal.sendTransaction({ to: arbiter.address, value: ethers.parseEther("0.02") }));
  await rec("registerWorker:skill-json", await work.connect(worker).registerWorker(H("agent:8004:nova-7"), H("json")));
  await rec("setDailySpendCap:10", await work.setDailySpendCap(U(10)));
  const deadline = Math.floor(Date.now() / 1000) + 86400;

  async function job(price, deliverable, label, { gated = false, settle = true } = {}) {
    await rec(label + ":postJob", await work.postJob(U(price), deadline, H("mandate:" + label), H("mldsa:" + label),
      H("schema:title,summary,entities"), gated ? 100 : 0, gated ? H("json") : ethers.ZeroHash));
    const id = await work.jobCount();
    await rec(label + ":selectWorker", await work.selectWorker(id, worker.address, H("agent:8004:nova-7")));
    await rec(label + ":approveExact", await token.approve(dep.contract, U(price)));
    await rec(label + ":fundEscrow", await work.fundEscrow(id));
    await rec(label + ":submitWork", await work.connect(worker).submitWork(id, H(JSON.stringify(deliverable))));
    if (!settle) return id;
    const v = verifyJob({ ...SPEC, delivered: deliverable, submittedHash: hashDeliverable(deliverable), deadlineMs: deadline * 1000 });
    console.log(label, "verifier", v.passed ? "PASS" : "FAIL", "-", v.reason);
    await rec(label + ":verify", await work.verify(id, v.passed, v.reason));
    if (v.passed && settle !== "net") await rec(label + ":release", await work.release(id, Number(id)));
    if (!v.passed) await rec(label + ":refund", await work.refundOnFailed(id, v.reason));
    return id;
  }
  const rep = async (label) => { const p = await work.getWorker(worker.address);
    console.log(label, "rep", p.reputation.toString(), "completed", p.completed.toString(), "failed", p.failed.toString(),
      "earned", Number(p.totalEarned) / 1e6, "workerBal", Number(await token.balanceOf(worker.address)) / 1e6); };

  await job(1, { title: "QDay Aevum", summary: "Post-quantum EVM testnet for agent payments.", entities: ["QDay", "Aevum", "tUSD8"] }, "gated-success", { gated: true });
  await rep("after gated success (rep 100->105):");
  await job(0.5, { title: "Broken", entities: "QDay" }, "failure");
  await rep("after failure refund (rep 105->90):");
  const n1 = await job(0.25, { title: "A", summary: "s", entities: [] }, "net1", { settle: "net" });
  const n2 = await job(0.25, { title: "B", summary: "s", entities: [] }, "net2", { settle: "net" });
  await rec("settleNet:2jobs-0.50", await work.settleNet([n1, n2], [101, 102]));
  await rep("after netting (rep 90->100):");
  const d = await job(0.25, { title: "Disputed", summary: "good work, principal disputes", entities: ["x"] }, "dispute", { settle: false });
  await rec("dispute:approveBond", await token.approve(dep.contract, U(1)));
  await rec("dispute:openBonded", await work.openDispute(d, arbiter.address));
  await rec("dispute:resolveWorkerWins", await work.connect(arbiter).resolveDispute(d, true));
  await rep("after dispute win (rep 100->102, payout 0.25+1 bond):");
  console.log("Principal final tUSD8", Number(await token.balanceOf(principal.address)) / 1e6);
  console.log("Stats jobs", (await work.jobCount()).toString(), "escrowed", Number(await work.totalEscrowed()) / 1e6,
    "paidOut", Number(await work.totalPaidOut()) / 1e6, "refunded", Number(await work.totalRefunded()) / 1e6);
  fs.writeFileSync("docs/ONCHAIN-EVIDENCE-V2.json", JSON.stringify(ev, null, 2));
  console.log("Evidence: docs/ONCHAIN-EVIDENCE-V2.json | Explorer https://explorer-test.qday.info/address/" + dep.contract);
}
main().catch((e) => { console.error(e); process.exit(1); });
