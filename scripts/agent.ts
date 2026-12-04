// Plan, approve, run and read payouts.
//   plan "Ada 0x... 1500 NGN; Bruno 0x... 5 BRL"
//   approve <id> [--cap 10] [--ttl 30]
//   run <id>
//   receipt <id>
// Run with: node --env-file=.env --import tsx scripts/agent.ts <command>
import { createPublicClient, formatUnits, http, parseUnits } from "viem";
import { celo } from "viem/chains";
import { runJob } from "../src/agent.js";
import { celoRpcUrl } from "../src/config.js";
import { liveRails } from "../src/execute.js";
import { approve } from "../src/mandate.js";
import { buildJob, defaultCap, estimatedTotal, parseIntent } from "../src/plan.js";
import { renderReceipt } from "../src/receipt.js";
import { loadJob, saveJob } from "../src/store.js";

const [cmd, arg, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

if (cmd === "plan") {
  const { lines, errors } = parseIntent(arg ?? "");
  errors.forEach((e) => console.log("could not read:", e));
  if (lines.length === 0) process.exit(1);
  const pub = createPublicClient({ chain: celo, transport: http(celoRpcUrl()) });
  const job = await buildJob(arg ?? "", lines, pub);
  saveJob(job);
  const d = job.usdtDecimals;
  for (const l of job.lines) {
    const out = l.status === "refused" ? l.refusal : `${formatUnits(l.amountOut, l.decimals)} ${l.symbol}, about ${formatUnits(l.estUsdt!, d)} USDT`;
    console.log(`  ${l.index + 1}. ${l.label ?? ""} ${l.recipient}  ${l.status === "refused" ? "REFUSED " : ""}${out}`);
  }
  console.log(`job ${job.id}: estimated total ${formatUnits(estimatedTotal(job), d)} USDT, default cap ${formatUnits(defaultCap(job), d)} USDT`);
  console.log(`approve with: approve ${job.id}`);
} else if (cmd === "approve") {
  const job = loadJob(arg!);
  const cap = flag("cap");
  approve(job, {
    approvedBy: "owner",
    ttlMinutes: Number(flag("ttl") ?? 30),
    capUsdt: cap ? parseUnits(cap, job.usdtDecimals) : undefined,
  });
  saveJob(job);
  const m = job.mandate!;
  console.log(`approved: cap ${formatUnits(m.capUsdt, job.usdtDecimals)} USDT until ${m.expiresAt}`);
} else if (cmd === "run") {
  const job = await runJob(arg!, liveRails(), { log: console.log });
  console.log(renderReceipt(job));
} else if (cmd === "receipt") {
  console.log(renderReceipt(loadJob(arg!)));
} else {
  console.log("commands: plan | approve | run | receipt");
}
