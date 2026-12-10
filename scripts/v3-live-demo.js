// V3 live demo: real flow on Aevum testnet, verifier via live Vercel API.
const { ethers } = require("ethers");
const fs = require("fs");
const { canonical, hashDeliverable } = require("../verifier/verify");
(async () => {
  const p = new ethers.JsonRpcProvider("https://rpc-test.qday.info");
  const principal = new ethers.Wallet(fs.readFileSync(process.env.HOME + "/.aevumwork/deployer.key", "utf8").trim(), p);
  const worker = ethers.Wallet.createRandom().connect(p);
  fs.writeFileSync("/tmp/v3-worker.key", worker.privateKey, { mode: 0o600 });
  const arbiter = ethers.Wallet.createRandom();
  fs.writeFileSync(process.env.HOME + "/.aevumwork/arbiter.key", arbiter.privateKey, { mode: 0o600 });
  const dep = JSON.parse(fs.readFileSync("deployment.json", "utf8"));
  const C = dep.contract, T = dep.token;
  const abi = [
    "function postJob(uint256,uint256,bytes32,bytes32,bytes32,int256,bytes32) returns(uint256)",
    "function selectWorker(uint256,address,bytes32)", "function acceptJob(uint256)",
    "function fundEscrow(uint256)", "function submitWork(uint256,bytes32)",
    "function release(uint256,uint256)", "function registerWorker(bytes32,bytes32)",
    "function setArbiter(address)", "function jobCount() view returns(uint256)",
    "function currentEscrow() view returns(uint256)", "function totalPaidOut() view returns(uint256)",
    "function getWorker(address) view returns(tuple(uint256,uint256,uint256,int256,bytes32,bytes32,bool))",
  ];
  const c = new ethers.Contract(C, abi, principal);
  const cw = new ethers.Contract(C, abi, worker);
  const tok = new ethers.Contract(T, ["function approve(address,uint256) returns(bool)", "function balanceOf(address) view returns(uint256)"], principal);
  const ev = { contract: C, worker: worker.address, arbiter: arbiter.address, txs: {} };
  const rec = async (name, txp) => { const tx = await txp; const r = await tx.wait(); ev.txs[name] = tx.hash; console.log(name, tx.hash, "block", r.blockNumber); return r; };

  console.log("principal tUSD8", ethers.formatUnits(await tok.balanceOf(principal.address), 6));
  await rec("fundWorkerGas", principal.sendTransaction({ to: worker.address, value: ethers.parseEther("0.03") }));
  await rec("setArbiterNeutral", c.setArbiter(arbiter.address));
  await rec("registerWorkerSkillJson", cw.registerWorker(ethers.keccak256(ethers.toUtf8Bytes("agent:8004:worker-v3")), ethers.keccak256(ethers.toUtf8Bytes("json"))));

  async function job(price, deliverableObj, label) {
    const deliv = canonical(deliverableObj);
    const hash = hashDeliverable(deliverableObj);
    const id = Number(await c.jobCount()) + 1;
    await rec(label + ":postJob", c.postJob(price, Math.floor(Date.now() / 1000) + 86400,
      ethers.keccak256(ethers.toUtf8Bytes("mandate:" + label + Date.now())),
      ethers.keccak256(ethers.toUtf8Bytes("attestation:" + label)), hash, 100, ethers.keccak256(ethers.toUtf8Bytes("json"))));
    await rec(label + ":selectWorker", c.selectWorker(id, worker.address, ethers.ZeroHash));
    await rec(label + ":acceptJob", cw.acceptJob(id));
    await rec(label + ":approveExact", tok.approve(C, price));
    await rec(label + ":fundEscrow", c.fundEscrow(id));
    await rec(label + ":submitWork", cw.submitWork(id, hash));
    const r = await fetch("https://aevumwork-ee6233869-8218.vercel.app/api/verify", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId: id, deliverable: deliv }) });
    const j = await r.json();
    console.log(label + ":apiVerify", r.status, JSON.stringify(j));
    ev.txs[label + ":verify"] = j.verifyTx;
    return { id, verdict: j };
  }

  const good = await job(100000, { title: "QDay summary", summary: "Agents hire agents.", entities: ["QDay", "AevumWork"] }, "success-0.10");
  if (good.verdict.passed) await rec("success-0.10:release", c.release(good.id, Date.now()));
  const bad = await job(50000, { title: "QDay summary", entities: ["QDay"] }, "failure-0.05");
  console.log("failure verdict passed =", bad.verdict.passed, "| refund unlocks after 1-day dispute window");
  const w = await c.getWorker(worker.address);
  console.log("worker rep", w[3].toString(), "completed", w[0].toString(), "balance", ethers.formatUnits(await tok.balanceOf(worker.address), 6));
  console.log("jobs", (await c.jobCount()).toString(), "locked", ethers.formatUnits(await c.currentEscrow(), 6), "paid", ethers.formatUnits(await c.totalPaidOut(), 6));
  ev.final = { jobs: Number(await c.jobCount()), locked: ethers.formatUnits(await c.currentEscrow(), 6), paid: ethers.formatUnits(await c.totalPaidOut(), 6), workerRep: Number(w[3]) };
  fs.writeFileSync("docs/ONCHAIN-EVIDENCE-V3.json", JSON.stringify(ev, null, 2));
  console.log("evidence written");
})().catch((e) => { console.error("ERR", e.message); process.exit(1); });
