import { Layer } from "effect";
import { storeContract } from "../../../core/testing.ts";
import { d1Stores } from "./index.ts";
import { sqliteD1 } from "./testing.ts";

storeContract(
  "D1",
  Layer.suspend(() => d1Stores(sqliteD1().client)),
);
