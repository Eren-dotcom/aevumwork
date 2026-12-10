const { ethers } = require("ethers"); const fs = require("fs");
(async () => {
  const p = new ethers.JsonRpcProvider("https://rpc-test.qday.info");
  const principal = new ethers.Wallet(fs.readFileSync(process.env.HOME + "/.aevumwork/deployer.key", "utf8").trim(), p);
  const dep = JSON.parse(fs.readFileSync("deployment.json", "utf8"));
  const art = JSON.parse(fs.readFileSync("artifacts/contracts/AevumBidBoard.sol/AevumBidBoard.json", "utf8"));
  const f = new ethers.ContractFactory(art.abi, art.bytecode, principal);
  const bb = await f.deploy(dep.contract); await bb.waitForDeployment();
  const addr = await bb.getAddress();
  console.log("BidBoard", addr, "deployTx", bb.deploymentTransaction().hash);
  dep.bidBoard = addr; dep.bidBoardDeployTx = bb.deploymentTransaction().hash;
  fs.writeFileSync("deployment.json", JSON.stringify(dep, null, 2));
  // live reverse-auction demo on a fresh open job
  const aw = new ethers.Contract(dep.contract, ["function postJob(uint256,uint256,bytes32,bytes32,bytes32,int256,bytes32) returns(uint256)", "function jobCount() view returns(uint256)"], principal);
  const id = Number(await aw.jobCount()) + 1;
  let tx = await aw.postJob(50000, Math.floor(Date.now()/1000)+86400, ethers.keccak256(ethers.toUtf8Bytes("auction-demo"+Date.now())), ethers.ZeroHash, ethers.ZeroHash, 100, ethers.keccak256(ethers.toUtf8Bytes("json")));
  await tx.wait(); console.log("auction job", id, tx.hash);
  const w1 = new ethers.Wallet(fs.readFileSync("/tmp/v3-worker.key","utf8").trim(), p);
  const w2 = ethers.Wallet.createRandom().connect(p);
  tx = await principal.sendTransaction({ to: w2.address, value: ethers.parseEther("0.02") }); await tx.wait();
  const b1 = new ethers.Contract(addr, art.abi, w1), b2 = new ethers.Contract(addr, art.abi, w2);
  tx = await b1.placeBid(id, 45000, 3600); await tx.wait(); console.log("bid w1(rep105) 0.045", tx.hash);
  tx = await b2.placeBid(id, 30000, 7200); await tx.wait(); console.log("bid w2(rep100) 0.030", tx.hash);
  const best = await b1.bestBid(id);
  console.log("bestBid", best[0], ethers.formatUnits(best[1],6), best[2].toString());
  fs.writeFileSync("docs/AUCTION-EVIDENCE.json", JSON.stringify({ bidBoard: addr, jobId: id, best: { worker: best[0], price: ethers.formatUnits(best[1],6), reputation: Number(best[2]) } }, null, 2));
})().catch(e => { console.error(e.message); process.exit(1); });
