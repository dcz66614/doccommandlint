/**
 * P043 T011 — run the oracle standalone and print the metrics as JSON.
 *
 * Usage (from the package root): `npx tsx tests/oracle/run-oracle.ts`
 */
import { runOracle } from "./oracle.js";

const result = await runOracle();
console.log(JSON.stringify(result, null, 2));
process.exit(result.passed ? 0 : 1);
