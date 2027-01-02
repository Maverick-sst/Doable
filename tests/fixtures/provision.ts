/** Provisions one project once stdin closes, so several can start together. */
import { once } from "node:events";
import { provision } from "@/src/runtime/deploy/local-target";

console.log("ready");
process.stdin.resume();
await once(process.stdin, "end");
console.log(await provision(process.argv[2]));
