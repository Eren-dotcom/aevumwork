const { expect } = require("chai");
const { ethers } = require("hardhat");

const H = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
const U = (n) => BigInt(Math.round(n * 1e6)); // tUSD8 base units

describe("AevumWork", function () {
  let token, work, principal, worker, worker2, arbiter, stranger;
  let chainNow = 0;
  const deadline = () => chainNow + 7 * 86400;

  beforeEach(async function () {
    [principal, worker, worker2, arbiter, stranger] = await ethers.getSigners();
    token = await (await ethers.getContractFactory("MockUSD8")).deploy();
    work = await (await ethers.getContractFactory("AevumWork")).deploy(await token.getAddress());
    await token.mint(principal.address, U(100));
    await token.mint(worker.address, U(10));
    chainNow = (await ethers.provider.getBlock("latest")).timestamp;
  });

  async function fundedJob(price = 5, who = worker) {
    await work.postJob(U(price), deadline(), H("mandate"), H("attestation"), ethers.ZeroHash, 0, ethers.ZeroHash);
    const id = await work.jobCount();
    await work.selectWorker(id, who.address, H("agent:8004:nova-7"));
    await work.connect(who).acceptJob(id);
    await token.approve(await work.getAddress(), U(price)); // exact amount only
    await work.fundEscrow(id);
    return id;
  }

  it("success path: post -> fund -> submit -> verify -> release, rep 100->105", async function () {
    const id = await fundedJob(5);
    await work.connect(worker).submitWork(id, H("deliverable-json"));
    await work.verify(id, true, "schema+hash+deadline ok");
    await expect(work.release(id, 1)).to.emit(work, "Paid");
    expect(await token.balanceOf(worker.address)).to.equal(U(15));
    const p = await work.getWorker(worker.address);
    expect(p.reputation).to.equal(105n);
    expect(p.completed).to.equal(1n);
    expect(p.totalEarned).to.equal(U(5));
    expect((await work.getJob(id)).status).to.equal(4n); // Paid
  });

  it("failure path: malformed work -> verify fails -> full refund, rep 100->85", async function () {
    const before = await token.balanceOf(principal.address);
    const id = await fundedJob(5, worker2);
    await work.connect(worker2).submitWork(id, H("malformed"));
    await work.verify(id, false, "schema failed: missing required key: summary");
    await expect(work.release(id, 1)).to.be.revertedWith("not verified");
    await expect(work.refundOnFailed(id, "x")).to.be.revertedWith("worker dispute window open");
    await ethers.provider.send("evm_increaseTime", [86401]);
    await ethers.provider.send("evm_mine", []);
    await work.refundOnFailed(id, "verification failed");
    expect(await token.balanceOf(principal.address)).to.equal(before);
    expect(await token.balanceOf(worker2.address)).to.equal(0n);
    const p = await work.getWorker(worker2.address);
    expect(p.reputation).to.equal(85n);
    expect(p.failed).to.equal(1n);
  });

  it("no worker = no escrow; only principal funds; only worker submits", async function () {
    await work.postJob(U(2), deadline(), H("m"), H("a"), H("s"), 0, ethers.ZeroHash);
    await expect(work.fundEscrow(1)).to.be.revertedWith("no worker selected");
    await work.selectWorker(1, worker.address, H("id"));
    await expect(work.connect(stranger).fundEscrow(1)).to.be.revertedWith("not principal");
    await token.approve(await work.getAddress(), U(2));
    await expect(work.fundEscrow(1)).to.be.revertedWith("worker has not accepted");
    await work.connect(worker).acceptJob(1);
    await work.fundEscrow(1);
    await expect(work.connect(stranger).submitWork(1, H("x"))).to.be.revertedWith("not worker");
  });

  it("nonce replay and double-pay are blocked", async function () {
    const id1 = await fundedJob(2);
    await work.connect(worker).submitWork(id1, H("a"));
    await work.verify(id1, true, "ok");
    await work.release(id1, 7);
    await expect(work.release(id1, 7)).to.be.revertedWith("not verified");
    const id2 = await fundedJob(2);
    await work.connect(worker).submitWork(id2, H("b"));
    await work.verify(id2, true, "ok");
    await expect(work.release(id2, 7)).to.be.revertedWith("nonce replay");
  });

  it("only verifier can verify", async function () {
    const id = await fundedJob(2);
    await work.connect(worker).submitWork(id, H("a"));
    await expect(work.connect(stranger).verify(id, true, "trust me")).to.be.revertedWith("not verifier");
  });

  it("bonded dispute: worker disputes failed verdict, neutral arbiter, wins price+bond, rep +2", async function () {
    await work.setArbiter(arbiter.address);
    const id = await fundedJob(5);
    await work.connect(worker).submitWork(id, H("good"));
    await work.verify(id, false, "schema failed");
    await token.connect(worker).approve(await work.getAddress(), U(1));
    await work.connect(worker).openDispute(id);
    await work.connect(arbiter).resolveDispute(id, true);
    expect(await token.balanceOf(worker.address)).to.equal(U(15)); // 10 -1 bond +5 +1 bond back
    expect((await work.getWorker(worker.address)).reputation).to.equal(102n);
  });

  it("bonded dispute: worker loses, bond forfeited to principal, rep -10", async function () {
    await work.setArbiter(arbiter.address);
    const id = await fundedJob(5);
    await work.connect(worker).submitWork(id, H("bad"));
    await work.verify(id, false, "schema failed");
    await token.connect(worker).approve(await work.getAddress(), U(1));
    await work.connect(worker).openDispute(id);
    const before = await token.balanceOf(principal.address);
    await work.connect(arbiter).resolveDispute(id, false);
    expect(await token.balanceOf(principal.address)).to.equal(before + U(6)); // price + forfeited bond
    expect((await work.getWorker(worker.address)).reputation).to.equal(90n);
  });

  it("dispute cannot bypass verification: no dispute before verdict, principal cannot dispute", async function () {
    const id = await fundedJob(5);
    await work.connect(worker).submitWork(id, H("garbage"));
    await token.connect(worker).approve(await work.getAddress(), U(1));
    await expect(work.connect(worker).openDispute(id)).to.be.revertedWith("no failed verdict");
    await work.verify(id, true, "ok");
    await expect(work.openDispute(id)).to.be.revertedWith("only worker disputes a failed verdict");
    await expect(work.connect(worker).release(id, 1)).to.be.revertedWith("not principal");
  });

  it("silent verifier: submitted job refunds after deadline+grace, no rep penalty", async function () {
    const now = (await ethers.provider.getBlock("latest")).timestamp;
    await work.postJob(U(2), now + 100, H("m"), H("a"), ethers.ZeroHash, 0, ethers.ZeroHash);
    await work.selectWorker(1, worker.address, H("id"));
    await work.connect(worker).acceptJob(1);
    await token.approve(await work.getAddress(), U(2));
    await work.fundEscrow(1);
    await work.connect(worker).submitWork(1, H("work"));
    await ethers.provider.send("evm_increaseTime", [100 + 86401]);
    await ethers.provider.send("evm_mine", []);
    const before = await token.balanceOf(principal.address);
    await work.refundExpired(1);
    expect(await token.balanceOf(principal.address)).to.equal(before + U(2));
    expect((await work.getWorker(worker.address)).reputation).to.equal(100n);
  });

  it("silent arbiter: dispute times out, refund + bond forfeit", async function () {
    await work.setArbiter(arbiter.address);
    const id = await fundedJob(5);
    await work.connect(worker).submitWork(id, H("bad"));
    await work.verify(id, false, "schema failed");
    await token.connect(worker).approve(await work.getAddress(), U(1));
    await work.connect(worker).openDispute(id);
    await ethers.provider.send("evm_increaseTime", [3 * 86401]);
    await ethers.provider.send("evm_mine", []);
    const before = await token.balanceOf(principal.address);
    await work.connect(stranger).timeoutDispute(id);
    expect(await token.balanceOf(principal.address)).to.equal(before + U(6));
  });

  it("expected hash binding: verifier cannot pass wrong-hash work; verdict cannot flip", async function () {
    await work.postJob(U(2), deadline(), H("m"), H("a"), H("expected"), 0, ethers.ZeroHash);
    await work.selectWorker(1, worker.address, H("id"));
    await work.connect(worker).acceptJob(1);
    await token.approve(await work.getAddress(), U(2));
    await work.fundEscrow(1);
    await work.connect(worker).submitWork(1, H("different"));
    await expect(work.verify(1, true, "ok")).to.be.revertedWith("workHash != expectedWorkHash");
    await work.verify(1, false, "hash mismatch");
    await expect(work.verify(1, true, "flip")).to.be.revertedWith("verdict already given");
  });

  it("reputation griefing blocked: no consent = no funding; identity cannot be overwritten", async function () {
    await work.connect(worker).registerWorker(H("real-id"), H("json"));
    await work.postJob(U(1), deadline(), H("m"), H("a"), ethers.ZeroHash, 0, ethers.ZeroHash);
    await work.selectWorker(1, worker.address, H("spoofed-id"));
    expect((await work.getWorker(worker.address)).erc8004Id).to.equal(H("real-id"));
    await token.approve(await work.getAddress(), U(1));
    await expect(work.fundEscrow(1)).to.be.revertedWith("worker has not accepted");
    expect((await work.getWorker(worker.address)).reputation).to.equal(100n);
  });

  it("netting: 3 verified jobs (5+3.5+2) settle in one tx, rep +15", async function () {
    const ids = [];
    for (const price of [5, 3.5, 2]) {
      const id = await fundedJob(price);
      await work.connect(worker).submitWork(id, H("job" + price));
      await work.verify(id, true, "ok");
      ids.push(id);
    }
    await expect(work.settleNet(ids, [11, 12, 13])).to.emit(work, "NetSettled");
    expect(await token.balanceOf(worker.address)).to.equal(U(20.5));
    expect((await work.getWorker(worker.address)).reputation).to.equal(115n);
  });

  it("expired job with no delivery refunds principal and penalises worker", async function () {
    const now = (await ethers.provider.getBlock("latest")).timestamp;
    await work.postJob(U(2), now + 5, H("m"), H("a"), H("s"), 0, ethers.ZeroHash);
    await work.selectWorker(1, worker.address, H("id"));
    await work.connect(worker).acceptJob(1);
    await token.approve(await work.getAddress(), U(2));
    await work.fundEscrow(1);
    await ethers.provider.send("evm_increaseTime", [10]);
    await ethers.provider.send("evm_mine", []);
    const before = await token.balanceOf(principal.address);
    await work.refundExpired(1);
    expect(await token.balanceOf(principal.address)).to.equal(before + U(2));
    expect((await work.getWorker(worker.address)).reputation).to.equal(85n);
  });

  it("reputation gate: low-rep worker cannot be selected for gated job", async function () {
    await work.postJob(U(10), deadline(), H("m"), H("a"), H("s"), 110, ethers.ZeroHash);
    await expect(work.selectWorker(1, worker.address, H("id"))).to.be.revertedWith("reputation below gate");
  });

  it("skill tags: registered skill matches, wrong skill rejected", async function () {
    await work.connect(worker).registerWorker(H("agent:8004:nova-7"), H("json"));
    await work.postJob(U(2), deadline(), H("m"), H("a"), H("s"), 0, H("json"));
    await work.selectWorker(1, worker.address, H("id")); // matches
    await work.postJob(U(2), deadline(), H("m"), H("a"), H("s"), 0, H("translation"));
    await expect(work.selectWorker(2, worker.address, H("id"))).to.be.revertedWith("skill mismatch");
  });

  it("daily spend cap: gross escrow counts, cap blocks over-spend", async function () {
    await work.setDailySpendCap(U(6));
    const id1 = await fundedJob(5);
    expect(id1).to.equal(1n);
    await work.postJob(U(2), deadline(), H("m"), H("a"), H("s"), 0, ethers.ZeroHash);
    await work.selectWorker(2, worker.address, H("id"));
    await work.connect(worker).acceptJob(2);
    await token.approve(await work.getAddress(), U(2));
    await expect(work.fundEscrow(2)).to.be.revertedWith("daily spend cap exceeded");
    expect(await work.spentToday(principal.address)).to.equal(U(5));
  });
});
