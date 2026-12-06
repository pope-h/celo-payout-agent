// Re-reads the ERC-8021 tag of every swap and payment whose receipt says
// "not found", and records what the chain says now. It only fills in a
// missing tag result; it sends nothing and changes no amounts or states.
//
//   node --env-file=.env --import tsx scripts/recheck-tags.ts
import { verifyTx } from "@celo/attribution-tags";
import { createPublicClient, http, type Hex } from "viem";
import { celo } from "viem/chains";
import { celoRpcUrl } from "../src/config.js";
import { listJobs, loadJob, saveJob } from "../src/store.js";

const pub = createPublicClient({ chain: celo, transport: http(celoRpcUrl()) });
const tagOf = async (hash: Hex) => (await verifyTx({ client: pub as any, hash }).catch(() => null))?.codes ?? null;

let fixed = 0;
for (const id of listJobs()) {
  const job = loadJob(id);
  let changed = false;
  for (const f of job.funding ?? []) {
    if (!f.tag) {
      f.tag = await tagOf(f.hash);
      if (f.tag) changed = true;
    }
  }
  for (const l of job.lines) {
    if (l.swapHash && !l.swapTag) {
      l.swapTag = await tagOf(l.swapHash);
      if (l.swapTag) changed = true;
    }
    if (l.transferHash && !l.transferTag) {
      l.transferTag = await tagOf(l.transferHash);
      if (l.transferTag) changed = true;
    }
  }
  if (changed) {
    saveJob(job);
    fixed++;
    console.log(`${id}: tag results filled in`);
  }
}
console.log(`done, ${fixed} job(s) updated`);
