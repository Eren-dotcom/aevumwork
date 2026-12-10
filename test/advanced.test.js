const assert = require("assert");
const { verifyJob, hashDeliverable } = require("../verifier/verify");
const { server, requirements } = require("../examples/x402-server");

(async () => {
  // Verifier: good passes, malformed fails, hash mismatch fails, late fails
  const spec = { requiredKeys: ["title", "summary", "entities"], types: { entities: "array" }, deadlineMs: Date.now() + 1e6 };
  const good = { title: "t", summary: "s", entities: ["QDay"] };
  assert.strictEqual(verifyJob({ ...spec, delivered: good, submittedHash: hashDeliverable(good) }).passed, true);
  assert.strictEqual(verifyJob({ ...spec, delivered: { title: "t" }, submittedHash: hashDeliverable({ title: "t" }) }).passed, false);
  assert.strictEqual(verifyJob({ ...spec, delivered: good, submittedHash: "0xdead" }).reason, "hash mismatch");
  assert.strictEqual(verifyJob({ ...spec, delivered: good, submittedHash: hashDeliverable(good), deadlineMs: Date.now() - 1 }).reason, "deadline missed");
  // canonical hash: key order irrelevant; missing submittedHash never passes
  assert.strictEqual(hashDeliverable({ b: 1, a: 2 }), hashDeliverable({ a: 2, b: 1 }));
  assert.strictEqual(verifyJob({ ...spec, delivered: good }).passed, false);
  console.log("verifier: 6/6");

  // x402 endpoint: unpaid -> 402 with exact requirements; paid header -> 200
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const unpaid = await fetch(base + "/hire");
  assert.strictEqual(unpaid.status, 402);
  const body = await unpaid.json();
  assert.strictEqual(body.accepts[0].chainId, 44005);
  assert.strictEqual(body.accepts[0].extra.verification, "required");
  const fake = await fetch(base + "/hire", { headers: { "x-payment": "test-proof" } });
  assert.strictEqual(fake.status, 402); // bare header is not payment proof
  server.close();
  console.log("x402 endpoint: 402 unpaid / 402 fake proof ✓");
  console.log("ADVANCED TESTS PASS");
})().catch((e) => { console.error(e); process.exit(1); });
