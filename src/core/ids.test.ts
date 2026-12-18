import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { AutomationId } from "../domain/Ids.ts";
import { mintAutomationId } from "./ids.ts";

describe("mintAutomationId", () => {
  it.effect("mints sortable ids of the contract's shape with fresh randomness each time", () =>
    Effect.gen(function* () {
      const first = yield* mintAutomationId;
      const same = yield* mintAutomationId;
      yield* TestClock.adjust("1 millis");
      const later = yield* mintAutomationId;
      for (const id of [first, same, later]) expect(Schema.is(AutomationId)(id)).toBe(true);
      // Minted in the same millisecond, they share the time part and differ in the random one.
      expect(same.slice(0, 14)).toBe(first.slice(0, 14));
      expect(same).not.toBe(first);
      expect(later > first && later > same).toBe(true);
    }),
  );
});
