const { ethers } = require("hardhat");
const fs = require("fs");
const { verifyJob, hashDeliverable } = require("../verifier/verify");
/**
 * End-to-end demo on Aevum testnet with ONE funded wallet:
 * principal = deployer; worker = a fresh address derived in-script.
 * NOTE: submitWork must come from the worker, so the worker needs a little
 * tQDAY for gas — the script tops it up from the deployer (testnet only).
 * Runs: success path (pay + rep) then failure path (refund + rep penalty).
 * Writes every tx hash to docs/ONCHAIN-EVIDENCE.json.
 */
const H = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
const U = (n) => BigInt(Math.round(n * 1e6));
const TUSD8 = process.env.TUSD8_ADDRESS || "0x456569838f1d43009A91ebA4263147Afd7233483";

async function main() {
  const [principal] = await ethers.getSigners();
  const dep = JSON.parse(fs.readFileSync("deployment.json", "utf8"));
  const work = await ethers.getContractAt("AevumWork", dep.contract, principal);
  const token = new ethers.Contract(TUSD8, [
    "function balanceOf(address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)",
  ], principal);
  const evidence = { contract: dep.contract, deployTx: dep.deployTx, txs: {} };
  const record = async (label, tx) => { const r = await tx.wait(); evidence.txs[label] = tx.hash; console.log(label, tx.hash, "gas", r.gasUsed.toString()); return r; };

  const worker = ethers.Wallet.createRandom().connect(ethers.provider);
  console.log("Principal:", principal.address, "\nWorker (Nova-7):", worker.address);
  console.log("Principal tUSD8:", Number(await token.balanceOf(principal.address)) / 1e6);
  await record("fundWorkerGas", await principal.sendTransaction({ to: worker.address, value: ethers.parseEther("0.05") }));

  const deadline = Math.floor(Date.now() / 1000) + 86400;
  async function runJob(price, deliverable, label) {
    await record(label + ":postJob", await work.postJob(U(price), deadline, H("mandate:" + label), H("mldsa-attestation:" + label), H("schema:title,summary,entities"), 0, ethers.ZeroHash));
    const id = await work.jobCount();
    await record(label + ":selectWorker", await work.selectWorker(id, worker.address, H("agent:8004:nova-7")));
    await record(label + ":approveExact", await token.approve(dep.contract, U(price)));
    await record(label + ":fundEscrow", await work.fundEscrow(id));
    await record(label + ":submitWork", await work.connect(worker).submitWork(id, H(JSON.stringify(deliverable))));
    const verdict = verifyJob({
      requiredKeys: ["title", "summary", "entities"],
      types: { title: "string", summary: "string", entities: "array" },
      delivered: deliverable, submittedHash: hashDeliverable(deliverable), deadlineMs: deadline * 1000,
    });
    console.log(label, "verifier:", verdict.passed ? "PASS" : "FAIL", "-", verdict.reason);
    await record(label + ":verify", await work.verify(id, verdict.passed, verdict.reason));
    if (verdict.passed) await record(label + ":release", await work.release(id, Number(id)));
    else await record(label + ":refund", await work.refundOnFailed(id, verdict.reason));
    const p = await work.getWorker(worker.address);
    console.log(label, "worker rep:", p.reputation.toString(), "completed:", p.completed.toString(), "failed:", p.failed.toString(),
      "earned:", Number(p.totalEarned) / 1e6, "tUSD8 | worker balance:", Number(await token.balanceOf(worker.address)) / 1e6);
    return id;
  }

  await runJob(2, { title: "QDay Aevum", summary: "Post-quantum EVM testnet for agent payments.", entities: ["QDay", "Aevum", "tUSD8"] }, "success");
  await runJob(2, { title: "Broken output", entities: "QDay" }, "failure");
  fs.writeFileSync("docs/ONCHAIN-EVIDENCE.json", JSON.stringify(evidence, null, 2));
  console.log("\nEvidence written to docs/ONCHAIN-EVIDENCE.json");
  console.log("Explorer: https://explorer-test.qday.info/address/" + dep.contract);
}
main().catch((e) => { console.error(e); process.exit(1); });
