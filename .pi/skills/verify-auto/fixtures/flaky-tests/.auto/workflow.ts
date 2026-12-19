// Verification fixture: runs a few "tests", writes failures to stderr, exits 1.
console.log("running 6 test files");
await Bun.sleep(400);
console.log("✓ src/core/runs.test.ts (14)");
console.log("✓ src/core/automations.test.ts (9)");
console.error("✗ src/executor/worker.test.ts > lease expiry requeues the run");
console.error("  AssertionError: expected 'interrupted' to be 'queued'");
console.error("    at worker.test.ts:88:21");
console.log("✓ src/http/runs.test.ts (6)");
process.exit(1);
