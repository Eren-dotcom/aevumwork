const { ethers } = require("hardhat");
const fs = require("fs");
/** Resume after demo timeout: settle verified net1 job, then bonded dispute
 *  with a fresh worker. Merges tx hashes parsed from /tmp/adv-demo.log. */
const H = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
const U = (n) => BigInt(Math.round(n * 1e6));
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
async function main() {
  const [principal] = await ethers.getSigners();
  const dep = JSON.parse(fs.readFileSync("deployment.json", "utf8"));
  const work = await ethers.getContractAt("AevumWork", dep.contract, principal);
  const token = new ethers.Contract(TUSD8, ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"], principal);
  const ev = { contract: dep.contract, deployTx: dep.deployTx, txs: {} };
  for (const line of fs.readFileSync("/tmp/adv-demo.log", "utf8").split("\n")) {
    const m = line.match(/^(\S+) (0x[0-9a-f]{64}) gas/);
    if (m) ev.txs[m[1]] = m[2];
  }
  const rec = async (label, tx) => { const r = await tx.wait(); ev.txs[label] = tx.hash; console.log(label, tx.hash, "gas", r.gasUsed.toString()); };
  console.log("Principal tUSD8", Number(await token.balanceOf(principal.address)) / 1e6, "jobs", (await work.jobCount()).toString());
  ev.txs["settleNet:net1-0.25"]="0x799ae5b51e2a402b6749b1dc08ae474e6db06647dba5c6aadc9fc4c58007b7b7";
  const worker = ethers.Wallet.createRandom().connect(ethers.provider);
  const arbiter = ethers.Wallet.createRandom().connect(ethers.provider);
  fs.writeFileSync("/tmp/adv-worker.key", worker.privateKey, { mode: 0o600 });
  console.log("Dispute worker", worker.address, "arbiter", arbiter.address);
  await rec("dispute:fundWorkerGas", await principal.sendTransaction({ to: worker.address, value: ethers.parseEther("0.03") }));
  await rec("dispute:fundArbiterGas", await principal.sendTransaction({ to: arbiter.address, value: ethers.parseEther("0.02") }));
  await rec("dispute:registerWorker", await work.connect(worker).registerWorker(H("agent:8004:dispute-worker"), H("json")));
  const deadline = Math.floor(Date.now() / 1000) + 86400;
  await rec("dispute:postJob", await work.postJob(U(0.25), deadline, H("mandate:dispute"), H("mldsa:dispute"), H("schema"), 0, ethers.ZeroHash));
  const id = await work.jobCount();
  await rec("dispute:selectWorker", await work.selectWorker(id, worker.address, H("agent:8004:dispute-worker")));
  await rec("dispute:approveExact", await token.approve(dep.contract, U(0.25)));
  await rec("dispute:fundEscrow", await work.fundEscrow(id));
  await rec("dispute:submitWork", await work.connect(worker).submitWork(id, H("good work, principal disputes")));
  await rec("dispute:approveBond", await token.approve(dep.contract, U(1)));
  await rec("dispute:openBonded", await work.openDispute(id, arbiter.address));
  await rec("dispute:resolveWorkerWins", await work.connect(arbiter).resolveDispute(id, true));
  const p = await work.getWorker(worker.address);
  console.log("Dispute worker rep", p.reputation.toString(), "balance", Number(await token.balanceOf(worker.address)) / 1e6, "(0.25 price + 1.00 bond)");
  console.log("Principal final tUSD8", Number(await token.balanceOf(principal.address)) / 1e6);
  console.log("Stats jobs", (await work.jobCount()).toString(), "escrowed", Number(await work.totalEscrowed()) / 1e6,
    "paidOut", Number(await work.totalPaidOut()) / 1e6, "refunded", Number(await work.totalRefunded()) / 1e6);
  fs.writeFileSync("docs/ONCHAIN-EVIDENCE-V2.json", JSON.stringify(ev, null, 2));
  console.log("Evidence written, tx count", Object.keys(ev.txs).length);
}
main().catch((e) => { console.error(e); process.exit(1); });
