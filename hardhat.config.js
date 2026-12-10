require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
/** Aevum testnet: chain 44005, Shanghai EVM, RPC https://rpc-test.qday.info */
const forkCfg = {
  forking: { url: "https://rpc-test.qday.info" },
  chainId: 44005,
  hardfork: "shanghai",
  chains: { 44005: { hardforkHistory: { byzantium: 0, constantinople: 0, petersburg: 0, istanbul: 0, muirGlacier: 0, berlin: 0, london: 0, arrowGlacier: 0, grayGlacier: 0, merge: 0, shanghai: 0 } } },
};
module.exports = {
  solidity: { version: "0.8.26", settings: { evmVersion: "shanghai", optimizer: { enabled: true, runs: 200 }, viaIR: true } },
  networks: {
    hardhat: process.env.FORK ? forkCfg : {},
    aevum: {
      url: process.env.AEVUM_RPC || "https://rpc-test.qday.info",
      chainId: 44005,
      accounts: process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [],
    },
  },
};
