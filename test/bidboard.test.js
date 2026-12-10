const { expect } = require("chai");
const { ethers } = require("hardhat");
describe("AevumBidBoard", function () {
  it("reverse auction: bids gated by budget/rep/deadline, best value wins", async function () {
    const [principal, w1, w2] = await ethers.getSigners();
    const Tok = await ethers.getContractFactory("MockUSD8");
    const tok = await Tok.deploy();
    const AW = await ethers.getContractFactory("AevumWork");
    const aw = await AW.deploy(await tok.getAddress());
    const BB = await ethers.getContractFactory("AevumBidBoard");
    const bb = await BB.deploy(await aw.getAddress());
    const dl = (await ethers.provider.getBlock("latest")).timestamp + 86400;
    await aw.postJob(1000000, dl, ethers.keccak256(ethers.toUtf8Bytes("m")), ethers.ZeroHash, ethers.ZeroHash, 100, ethers.ZeroHash);
    await bb.connect(w1).placeBid(1, 900000, 3600);
    await bb.connect(w2).placeBid(1, 500000, 7200);
    await expect(bb.connect(w1).placeBid(1, 2000000, 3600)).to.be.revertedWith("bid above budget");
    await expect(bb.placeBid(1, 100, 3600)).to.be.revertedWith("principal cannot bid");
    const best = await bb.bestBid(1);
    expect(best.worker).to.equal(w2.address); // same rep, half price
    await bb.connect(w2).withdrawBid(1);
    expect((await bb.bestBid(1)).worker).to.equal(w1.address);
    expect(await bb.bidCount(1)).to.equal(2);
  });
});
