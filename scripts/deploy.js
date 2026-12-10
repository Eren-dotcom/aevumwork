const { ethers } = require("hardhat");
// Official tUSD8 on Aevum testnet (chain 44005), 6 decimals.
const TUSD8 = process.env.TUSD8_ADDRESS || "0x456569838f1d43009A91ebA4263147Afd7233483";
async function main() {
  const [deployer] = await ethers.getSigners();
  const net = await ethers.provider.getNetwork();
  console.log("Deployer:", deployer.address, "| chainId:", net.chainId.toString());
  console.log("tQDAY balance:", ethers.formatEther(await ethers.provider.getBalance(deployer.address)));
  const token = new ethers.Contract(TUSD8, ["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"], deployer);
  console.log("tUSD8 balance:", Number(await token.balanceOf(deployer.address)) / 1e6, "| decimals:", await token.decimals());
  const work = await (await ethers.getContractFactory("AevumWork")).deploy(TUSD8);
  await work.waitForDeployment();
  const addr = await work.getAddress();
  console.log("AevumWork deployed:", addr);
  console.log("Explorer: https://explorer-test.qday.info/address/" + addr);
  console.log("Deploy tx:", work.deploymentTransaction().hash);
  require("fs").writeFileSync("deployment.json", JSON.stringify({ chainId: 44005, contract: addr, token: TUSD8, deployTx: work.deploymentTransaction().hash, deployer: deployer.address }, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
