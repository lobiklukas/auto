// Verification fixture: a multi-step build that succeeds after a few seconds.
const steps = ["resolve deps", "typecheck", "bundle client", "bundle worker", "upload assets"];
for (const [index, step] of steps.entries()) {
  console.log(`[${index + 1}/${steps.length}] ${step}`);
  await Bun.sleep(600);
  console.log(`  ✓ ${step} (${120 + index * 37} ms)`);
}
console.log(`build ${process.env.AUTO_RUN_ID ?? "unknown"} ready`);
