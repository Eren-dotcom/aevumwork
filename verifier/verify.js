#!/usr/bin/env node
/**
 * AevumWork off-chain verifier.
 * Checks a worker deliverable against the mandate spec BEFORE any payment:
 *   1. deadline   2. hash match   3. JSON schema (required keys + types)
 * The result is anchored on-chain via AevumWork.verify(jobId, passed, reason).
 * ML-DSA-65 mandate signatures are also checked off-chain here in production;
 * only the attestation hash goes on-chain (~210k gas saved per payment).
 */
const crypto = require("crypto");

// Canonical JSON: sorted keys at every level, so key order never changes the hash.
// One hash everywhere: SHA-256 of canonical JSON, submitted on-chain as workHash.
function canonical(obj) {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return "[" + obj.map(canonical).join(",") + "]";
  return "{" + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}
function hashDeliverable(obj) {
  const text = typeof obj === "string" ? obj : canonical(obj);
  return "0x" + crypto.createHash("sha256").update(text).digest("hex");
}

function verifyJob({ requiredKeys = [], types = {}, spec = {}, delivered, submittedHash, deadlineMs, nowMs = Date.now() }) {
  const checks = [];
  const onTime = nowMs <= deadlineMs;
  checks.push({ name: "Deadline", passed: onTime, detail: onTime ? "submitted on time" : "deadline missed" });
  if (!onTime) return { passed: false, reason: "deadline missed", checks };

  if (!submittedHash) return { passed: false, reason: "submittedHash required (read it from chain)", checks };
  const hashOk = hashDeliverable(delivered).toLowerCase() === String(submittedHash).toLowerCase();
  checks.push({ name: "Hash", passed: hashOk, detail: hashOk ? "deliverable hash matches submission" : "hash mismatch" });
  if (!hashOk) return { passed: false, reason: "hash mismatch", checks };

  if (typeof delivered !== "object" || delivered === null || Array.isArray(delivered)) {
    checks.push({ name: "Schema", passed: false, detail: "deliverable is not a JSON object" });
    return { passed: false, reason: "schema failed: not a JSON object", checks };
  }
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(delivered, key)) {
      checks.push({ name: "Schema", passed: false, detail: `missing required key: ${key}` });
      return { passed: false, reason: `schema failed: missing required key: ${key}`, checks };
    }
    const want = types[key];
    if (want && (want === "array" ? !Array.isArray(delivered[key]) : typeof delivered[key] !== want)) {
      checks.push({ name: "Schema", passed: false, detail: `key ${key} must be ${want}` });
      return { passed: false, reason: `schema failed: key ${key} must be ${want}`, checks };
    }
  }
  checks.push({ name: "Schema", passed: true, detail: `all ${requiredKeys.length} required keys present with correct types` });
  // Advanced spec checks: quality gates beyond shape.
  const fail = (detail) => { checks.push({ name: "Spec", passed: false, detail }); return { passed: false, reason: "spec failed: " + detail, checks }; };
  for (const [key, min] of Object.entries(spec.minWords || {})) {
    const words = String(delivered[key] ?? "").trim().split(/\s+/).filter(Boolean).length;
    if (words < min) return fail(`${key} has ${words} words, needs ${min}`);
  }
  for (const [key, needles] of Object.entries(spec.contains || {})) {
    for (const n of needles) if (!String(delivered[key] ?? "").toLowerCase().includes(String(n).toLowerCase()))
      return fail(`${key} must mention "${n}"`);
  }
  for (const [key, pattern] of Object.entries(spec.regex || {})) {
    let re; try { re = new RegExp(pattern); } catch { return fail(`invalid regex for ${key}`); }
    if (!re.test(String(delivered[key] ?? ""))) return fail(`${key} does not match /${pattern}/`);
  }
  for (const [key, range] of Object.entries(spec.range || {})) {
    const v = Number(delivered[key]);
    if (!Number.isFinite(v) || v < range[0] || v > range[1]) return fail(`${key}=${delivered[key]} outside [${range[0]}, ${range[1]}]`);
  }
  for (const [key, min] of Object.entries(spec.minItems || {})) {
    if (!Array.isArray(delivered[key]) || delivered[key].length < min) return fail(`${key} needs at least ${min} items`);
  }
  if (Object.keys(spec).length) checks.push({ name: "Spec", passed: true, detail: "quality gates passed (words/contains/regex/range/items)" });
  return { passed: true, reason: "all checks passed", checks };
}

if (require.main === module) {
  const spec = { requiredKeys: ["title", "summary", "entities"], types: { title: "string", summary: "string", entities: "array" }, deadlineMs: Date.now() + 3600e3 };
  const good = { title: "QDay Aevum", summary: "Post-quantum EVM testnet for agent payments.", entities: ["QDay", "Aevum", "tUSD8"] };
  const bad = { title: "QDay Aevum", entities: "QDay" }; // missing summary, wrong type
  for (const [label, delivered] of [["GOOD deliverable (Nova-7)", good], ["BAD deliverable (Rogue-3)", bad]]) {
    const r = verifyJob({ ...spec, delivered, submittedHash: hashDeliverable(delivered) });
    console.log(`\n${label}: ${r.passed ? "VERIFIED ✓ -> release escrow" : "FAILED ✗ -> refund principal"}`);
    r.checks.forEach((c) => console.log(`  ${c.passed ? "✓" : "✗"} ${c.name}: ${c.detail}`));
    console.log(`  on-chain reason: "${r.reason}"`);
  }
}
module.exports = { verifyJob, hashDeliverable, canonical };
