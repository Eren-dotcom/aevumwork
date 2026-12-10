#!/usr/bin/env node
/**
 * AevumWork MCP server (stdio, JSON-RPC 2.0) — let any AI agent hire safely.
 * Tools: aevumwork_stats (live on-chain), aevumwork_reputation,
 *        aevumwork_verify (offline schema/hash/deadline check before paying).
 * Env: RPC_URL (default https://rpc-test.qday.info), AEVUMWORK_CONTRACT.
 * Add: claude mcp add aevumwork -- node examples/mcp-server.mjs
 */
import readline from "node:readline";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { verifyJob, hashDeliverable } = require("../verifier/verify.js");
const RPC = process.env.RPC_URL || "https://rpc-test.qday.info";
const CONTRACT = process.env.AEVUMWORK_CONTRACT || "0x6110d0679B415882A1EdFea9919E2B2742A22DFa";
// eth_call selectors: jobCount() totalEscrowed() totalPaidOut() totalRefunded()
const SEL = { jobs: "0x4c5d8a0f", esc: "0xf9168231", cur: "0x3a6441e0", paid: "0x1357e1dc", ref: "0xd9082962", getJob: "0xbf22c457", getWorker: "0xc011b1c3" };
async function callRaw(data) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: CONTRACT, data }, "latest"] }) });
  if (!r.ok) throw new Error("RPC HTTP " + r.status);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
const call = async (data) => BigInt(await callRaw(data));
const words = (hex) => hex.slice(2).match(/.{64}/g) || [];
const tools = [
  { name: "aevumwork_stats", description: "Live AevumWork stats from Aevum testnet: jobs, escrowed, paid out, refunded (tUSD8). Read before hiring.",
    inputSchema: { type: "object", properties: {} } },
  { name: "aevumwork_verify", description: "Verify a worker deliverable against the ON-CHAIN workHash + deadline for jobId (schema+hash+deadline) BEFORE releasing escrow.",
    inputSchema: { type: "object", required: ["jobId", "deliverable", "requiredKeys"],
      properties: { jobId: { type: "number" }, deliverable: { type: "object" }, requiredKeys: { type: "array", items: { type: "string" } } } } },
  { name: "aevumwork_reputation", description: "On-chain reputation of a worker address: completed, failed, totalEarned, reputation.",
    inputSchema: { type: "object", required: ["worker"], properties: { worker: { type: "string" } } } },
];
async function runTool(name, args = {}) {
  if (name === "aevumwork_verify") {
    if (args.jobId === undefined) throw new Error("jobId required: hash/deadline are read from chain");
    const w = words(await callRaw(SEL.getJob + BigInt(args.jobId).toString(16).padStart(64, "0")));
    const v = verifyJob({ requiredKeys: args.requiredKeys, delivered: args.deliverable,
      submittedHash: "0x" + w[8], deadlineMs: Number(BigInt("0x" + w[4])) * 1000 });
    return { jobId: args.jobId, onChainWorkHash: "0x" + w[8], ...v,
      rule: v.passed ? "principal may release escrow" : "refund after dispute window, pay worker 0" };
  }
  if (name === "aevumwork_reputation") {
    if (!/^0x[0-9a-fA-F]{40}$/.test(args.worker || "")) throw new Error("worker must be an address");
    const w = words(await callRaw(SEL.getWorker + args.worker.slice(2).toLowerCase().padStart(64, "0")));
    let rep = BigInt("0x" + w[3]); if (rep > 2n ** 255n) rep -= 2n ** 256n;
    return { worker: args.worker, completed: Number(BigInt("0x" + w[0])), failed: Number(BigInt("0x" + w[1])),
      totalEarned: Number(BigInt("0x" + w[2])) / 1e6, reputation: Number(rep), registered: BigInt("0x" + w[6]) === 1n };
  }
  if (name === "aevumwork_stats") {
    const [jobs, esc, cur, paid, ref] = await Promise.all([call(SEL.jobs), call(SEL.esc), call(SEL.cur), call(SEL.paid), call(SEL.ref)]);
    return { contract: CONTRACT, network: "Aevum testnet 44005", jobs: Number(jobs),
      escrowedLifetime: Number(esc) / 1e6, currentlyLocked: Number(cur) / 1e6,
      paidOut: Number(paid) / 1e6, refunded: Number(ref) / 1e6,
      explorer: `https://explorer-test.qday.info/address/${CONTRACT}` };
  }
  throw new Error("unknown tool " + name);
}
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  try {
    if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} },
      serverInfo: { name: "aevumwork", version: "1.0.0" } });
    else if (msg.method === "ping") reply({});
    else if (msg.method === "tools/list") reply({ tools });
    else if (msg.method === "tools/call") {
      const out = await runTool(msg.params.name, msg.params.arguments);
      reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    } else if (msg.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id,
        error: { code: -32601, message: "method not found: " + msg.method } }) + "\n");
    }
  } catch (e) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id,
      error: { code: -32000, message: String(e.message || e) } }) + "\n");
  }
});
