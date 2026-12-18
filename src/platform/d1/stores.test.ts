import { storeContract } from "../../core/testing.ts";
import { sqliteTestStores } from "./testing.ts";

storeContract("D1 over SQLite", sqliteTestStores);
