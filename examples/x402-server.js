#!/usr/bin/env node
/**
 * x402 labour endpoint: an agent that wants work done gets HTTP 402 with
 * exact payment requirements; paying funds AevumWork escrow, and release
 * still requires verification. x402 proves payment. AevumWork proves work.
 *   node examples/x402-server.js   →  curl -i localhost:8402/hire
 */
const http = require("http");
const CONTRACT = process.env.AEVUMWORK_CONTRACT || "0x6110d0679B415882A1EdFea9919E2B2742A22DFa";
const requirements = {
  x402Version: 1,
  accepts: [{
    scheme: "exact", network: "aevum-testnet", chainId: 44005,
    asset: "0x456569838f1d43009A91ebA4263147Afd7233483", // tUSD8, 6 decimals
    maxAmountRequired: "2000000", // 2.00 tUSD8
    payTo: CONTRACT, resource: "/hire",
    description: "Verified agent labour: escrow releases only after schema+hash+deadline verification; failed work refunds in full.",
    extra: { name: "AevumWork", verification: "required", refundOnFailure: true,
      paymentProof: "x-payment header = tx hash of fundEscrow(jobId) on Aevum testnet; verified on-chain here" },
  }],
};
const RPC = process.env.RPC_URL || "https://rpc-test.qday.info";
const ESCROW_FUNDED = "0x4a2cd88ec7a748d5b20b3512d7249c67745777b219009075c745923684e9653d";
async function verifyPayment(txHash) {
  // Real proof check: tx must be mined, successful, to the AevumWork
  // contract, and contain an EscrowFunded event. A bare header is not payment.
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash || "")) return { ok: false, reason: "x-payment must be a tx hash" };
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [txHash] }) });
  const j = await r.json();
  const receipt = j.result;
  if (!receipt) return { ok: false, reason: "tx not mined / not found" };
  if (receipt.status !== "0x1") return { ok: false, reason: "tx reverted" };
  if ((receipt.to || "").toLowerCase() !== CONTRACT.toLowerCase()) return { ok: false, reason: "tx not to AevumWork contract" };
  const log = (receipt.logs || []).find((l) => l.topics[0] === ESCROW_FUNDED);
  if (!log) return { ok: false, reason: "no EscrowFunded event in tx" };
  return { ok: true, jobId: Number(BigInt(log.topics[1])), block: parseInt(receipt.blockNumber, 16) };
}
const server = http.createServer(async (req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url !== "/hire") { res.writeHead(404); return res.end(JSON.stringify({ error: "not found" })); }
  if (!req.headers["x-payment"]) {
    res.writeHead(402);
    return res.end(JSON.stringify({ error: "Payment Required", ...requirements }));
  }
  const proof = await verifyPayment(req.headers["x-payment"]).catch((e) => ({ ok: false, reason: String(e.message || e) }));
  if (!proof.ok) {
    res.writeHead(402);
    return res.end(JSON.stringify({ error: "Payment proof invalid: " + proof.reason, ...requirements }));
  }
  res.writeHead(200);
  res.end(JSON.stringify({ status: "escrow-funded", jobId: proof.jobId, block: proof.block,
    next: "worker delivers → verifier checks schema+hash+deadline → release or refund",
    contract: CONTRACT, explorer: `https://explorer-test.qday.info/address/${CONTRACT}` }));
});
if (require.main === module) server.listen(process.env.PORT || 8402, () =>
  console.log("x402 labour endpoint on :" + (process.env.PORT || 8402) + "  GET /hire → 402"));
module.exports = { server, requirements, verifyPayment };
