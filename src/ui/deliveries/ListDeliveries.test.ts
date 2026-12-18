import { describe, expect, it } from "@effect/vitest";
import type { Delivery } from "../../domain/Delivery.ts";
import { testDelivery } from "../../domain/testing.ts";
import { awaitingEvaluation } from "./ListDeliveries.ts";

const pending: Delivery = { ...testDelivery(null), status: "pending", reason: null };
const receivedAt = Date.parse(pending.receivedAt);

describe("awaitingEvaluation", () => {
  it("waits for a pending delivery for a minute, then no longer", () => {
    expect(awaitingEvaluation(pending, receivedAt + 59_000)).toBe(true);
    expect(awaitingEvaluation(pending, receivedAt + 60_000)).toBe(false);
  });

  it("does not wait for an evaluated delivery", () => {
    expect(awaitingEvaluation(testDelivery(null), receivedAt)).toBe(false);
  });
});
