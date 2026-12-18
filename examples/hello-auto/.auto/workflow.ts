/**
 * A deterministic workflow: greets the event's `name` with the `GREETING` env
 * variable the operator defined in the UI, and prints the run identity.
 */
const event: unknown = JSON.parse(process.env.AUTO_EVENT ?? "{}");
const greeting = process.env.GREETING ?? "hello";
const who =
  typeof event === "object" && event !== null && "name" in event && typeof event.name === "string"
    ? event.name
    : "world";
console.log(`${greeting}, ${who}!`);
console.log(
  `run=${process.env.AUTO_RUN_ID ?? "unknown"} automation=${process.env.AUTO_AUTOMATION_ID ?? "unknown"}`,
);
