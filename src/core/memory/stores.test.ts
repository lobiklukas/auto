import { storeContract } from "../testing.ts";
import { memoryStores } from "./index.ts";

storeContract("memory", memoryStores);
