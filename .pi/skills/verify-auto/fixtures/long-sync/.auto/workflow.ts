// Verification fixture: streams one line per second for ~5 minutes, so a run stays "running".
const total = Number(process.env.SYNC_SECONDS ?? "300");
for (let tick = 1; tick <= total; tick++) {
  console.log(`sync batch ${tick}/${total}: ${tick * 128} records`);
  if (tick % 15 === 0) console.error(`warn: upstream slow at batch ${tick}`);
  await Bun.sleep(1000);
}
console.log("sync complete");
