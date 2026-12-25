import { describe, expect, it } from "@effect/vitest";
import type { Delivery } from "../../domain/Delivery.ts";
import { DeliveryId } from "../../domain/Ids.ts";
import { testDelivery, testRun } from "../../domain/testing.ts";
import { firstEventOf, type HookSource } from "./FirstEvent.ts";

/** The `n`th delivery, a higher one newer. */
const delivery = (n: number, fields: Partial<Delivery>): Delivery => ({
  ...testDelivery(null),
  id: DeliveryId.make(`dlv_${String(n).padStart(26, "0")}`),
  ...fields,
});
const accepted = (n: number) => delivery(n, { ...testDelivery(testRun()), id: delivery(n, {}).id });
const rejected = (n: number) => delivery(n, { status: "rejected", reason: "token required" });
const pending = (n: number) => delivery(n, { status: "pending", reason: null });
const receivedAt = Date.parse(testDelivery(null).receivedAt);

const firstOf = (
  deliveries: ReadonlyArray<Delivery>,
  options: { readonly source?: HookSource; readonly limit?: number; readonly readAt?: number } = {},
) => firstEventOf(deliveries, { source: "http", limit: 50, readAt: receivedAt, ...options });

describe("firstEventOf", () => {
  it("waits while nothing came, whatever was run by hand or sent to another trigger", () => {
    expect(firstOf([])).toEqual({ _tag: "Waiting" });
    expect(firstOf([delivery(1, { source: "manual", status: "accepted" })])).toEqual({
      _tag: "Waiting",
    });
    expect(firstOf([accepted(1)], { source: "sentry" })).toEqual({ _tag: "Waiting" });
  });

  it("is the oldest event that got through, a filtered one too", () => {
    expect(firstOf([rejected(4), accepted(3), delivery(2, {}), rejected(1)])).toEqual({
      _tag: "Arrived",
      delivery: delivery(2, {}),
    });
  });

  it("is the newest refusal while none got through", () => {
    expect(firstOf([rejected(2), rejected(1)])).toEqual({
      _tag: "Refused",
      delivery: rejected(2),
    });
  });

  it("checks a pending one for a minute, then calls it refused", () => {
    expect(firstOf([pending(2), rejected(1)])).toEqual({ _tag: "Checking", delivery: pending(2) });
    expect(firstOf([pending(2)], { readAt: receivedAt + 60_000 })).toEqual({
      _tag: "Refused",
      delivery: pending(2),
    });
  });

  it("can't tell from a full list of other deliveries", () => {
    const manual = [1, 2].map((n) => delivery(n, { source: "manual", status: "accepted" }));
    expect(firstOf(manual, { limit: 2 })).toEqual({ _tag: "Unknown" });
    expect(firstOf([...manual, accepted(0)], { limit: 3 })).toMatchObject({ _tag: "Arrived" });
  });
});
