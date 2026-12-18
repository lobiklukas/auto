import { Layer } from "effect";
import { runStoreContract } from "../../../core/testing.ts";
import { d1Stores } from "./index.ts";
import { sqliteD1 } from "./testing.ts";

runStoreContract(
  "D1",
  Layer.suspend(() => d1Stores(sqliteD1().client)),
);
