// AevumWork verifier service (Vercel serverless).
// Computes the verdict itself from the deliverable + on-chain job state,
// then submits verify(jobId, passed, reason) with the verifier key.
// It cannot be told what verdict to give: schema + SHA-256 hash + deadline
// are all checked here against the workHash anchored on-chain.
const { ethers } = require("ethers");

const RPC = "https://rpc-test.qday.info";
const CONTRACT = "0x6110d0679B415882A1EdFea9919E2B2742A22DFa";
const ABI = [
  "function getJob(uint256) view returns (tuple(uint256 id,address principal,address worker,uint256 price,uint256 deadline,bytes32 mandateHash,bytes32 attestationHash,bytes32 expectedWorkHash,bytes32 workHash,uint8 status,bool verificationFailed,uint256 disputeBond,address arbiter,address disputedBy,int256 minReputation,bytes32 requiredSkill,bool workerAccepted,uint256 verdictAt,uint256 disputeDeadline))",
  "function verify(uint256 jobId, bool passed, string reason)",
];
const REQUIRED = ["title", "summary", "entities"];

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const { jobId, deliverable, spec } = req.body || {};
  if (jobId === undefined || deliverable === undefined)
    return res.status(400).json({ error: "jobId and deliverable required" });
  if (!process.env.VERIFIER_PRIVATE_KEY)
    return res.status(500).json({ error: "verifier not configured" });
  try {
    const provider = new ethers.JsonRpcProvider(RPC);
    const wallet = new ethers.Wallet(process.env.VERIFIER_PRIVATE_KEY, provider);
    const c = new ethers.Contract(CONTRACT, ABI, wallet);
    const job = await c.getJob(jobId);
    if (Number(job.status) !== 2)
      return res.status(400).json({ error: "job not in Submitted state", status: Number(job.status) });

    const canonical = typeof deliverable === "string" ? deliverable : JSON.stringify(deliverable);
    let parsed = null, reason = "";
    try { parsed = JSON.parse(canonical); } catch { reason = "deliverable is not valid JSON"; }
    const hash = ethers.sha256(ethers.toUtf8Bytes(canonical));
    if (!reason && hash.toLowerCase() !== job.workHash.toLowerCase())
      reason = "hash mismatch: deliverable does not match on-chain workHash";
    if (!reason) {
      const missing = REQUIRED.filter((k) => !(k in parsed));
      if (missing.length) reason = "schema failed: missing required key: " + missing.join(", ");
    }
    if (!reason && spec && typeof spec === "object") {
      for (const [k, min] of Object.entries(spec.minWords || {})) {
        const w = String(parsed[k] ?? "").trim().split(/\s+/).filter(Boolean).length;
        if (w < min) { reason = `spec failed: ${k} has ${w} words, needs ${min}`; break; }
      }
      if (!reason) for (const [k, needles] of Object.entries(spec.contains || {})) {
        for (const n of needles) if (!String(parsed[k] ?? "").toLowerCase().includes(String(n).toLowerCase()))
          { reason = `spec failed: ${k} must mention "${n}"`; break; }
        if (reason) break;
      }
      if (!reason) for (const [k, min] of Object.entries(spec.minItems || {})) {
        if (!Array.isArray(parsed[k]) || parsed[k].length < min) { reason = `spec failed: ${k} needs ${min}+ items`; break; }
      }
    }
    if (!reason && Math.floor(Date.now() / 1000) > Number(job.deadline))
      reason = "deadline missed";
    const passed = !reason;
    const tx = await c.verify(jobId, passed, passed ? "schema+hash+spec+deadline OK" : reason);
    const receipt = await tx.wait();
    return res.status(200).json({
      jobId: String(jobId), passed, reason: passed ? "schema+hash+spec+deadline OK" : reason,
      workHash: job.workHash, computedHash: hash,
      verifyTx: tx.hash, block: receipt.blockNumber,
      explorer: "https://explorer-test.qday.info/tx/" + tx.hash,
    });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e).slice(0, 300) });
  }
};
