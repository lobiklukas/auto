import { runStoreContract } from "../testing.ts";
import { memoryStores } from "./index.ts";

runStoreContract("memory", memoryStores);
