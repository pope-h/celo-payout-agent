import { formatUnits } from "viem";
import type { Job, Line } from "./types.js";

const CELOSCAN = "https://celoscan.io/tx/";

function lineBlock(job: Job, l: Line): string {
  const who = l.label ? `${l.label} (${l.recipient})` : l.recipient;
  const out = `${formatUnits(l.amountOut, l.decimals)} ${l.symbol}`;
  if (l.status === "refused") return `- Line ${l.index + 1}: ${who}, ${out}\n  REFUSED, nothing sent: ${l.refusal}`;
  const rows = [`- Line ${l.index + 1}: ${who}, ${out}`, `  Status: ${l.status.toUpperCase()}`];
  if (l.rate) rows.push(`  Rate captured: 1 USDT = ${l.rate} ${l.symbol} (quote ${l.quoteId})`);
  if (l.takerPays !== undefined)
    rows.push(`  Cost: ${formatUnits(l.takerPays, job.usdtDecimals)} USDT, of which fee ${formatUnits(l.feeAmount ?? 0n, job.usdtDecimals)} USDT`);
  // Makers may deliver a little more than asked. The recipient gets exactly
  // the planned amount; the rest stays in the agent's float, and we say so.
  if (l.received !== undefined && l.received > l.amountOut)
    rows.push(`  Swap delivered ${formatUnits(l.received, l.decimals)} ${l.symbol}; the extra ${formatUnits(l.received - l.amountOut, l.decimals)} stays in the agent's float`);
  if (l.swapHash) rows.push(`  Swap: ${CELOSCAN}${l.swapHash}  tag ${l.swapTag?.join(",") ?? "not found"}`);
  if (l.transferHash) rows.push(`  Payment: ${CELOSCAN}${l.transferHash}  tag ${l.transferTag?.join(",") ?? "not found"}`);
  if (l.revertedSwapHash) rows.push(`  Earlier swap reverted, no funds moved: ${CELOSCAN}${l.revertedSwapHash}`);
  if (l.error) rows.push(`  Note: ${l.error}`);
  return rows.join("\n");
}

// A line is public once it touched the chain, since anyone can already read it there.
export const onChain = (l: Line) => !!(l.swapHash || l.transferHash || l.revertedSwapHash);

// The public copy for a shared link: only what is already on chain. Names,
// the request text, error details and unsent recipients stay with the owner.
export function toPublic(job: Job): Job {
  return {
    ...job,
    text: "",
    lines: job.lines.filter(onChain).map((l) => ({ ...l, label: undefined, error: undefined, refusal: undefined })),
    mandate: job.mandate && { ...job.mandate, approvedBy: "owner" },
  };
}

// States what happened, including what did not.
export function renderReceipt(job: Job, opts: { publicView?: boolean } = {}): string {
  const total = job.lines.length;
  const unsent = opts.publicView ? total - job.lines.filter(onChain).length : 0;
  if (opts.publicView) job = toPublic(job);
  const m = job.mandate;
  const paid = job.lines.filter((l) => l.status === "paid");
  const spent = paid.reduce((a, l) => a + (l.takerPays ?? 0n), 0n);
  const head = [
    `Payout receipt ${job.id}`,
    ...(opts.publicView ? [] : [`Request: ${job.text.replace(/\s*\n\s*/g, " / ")}`]),
    m
      ? `Mandate: cap ${formatUnits(m.capUsdt, job.usdtDecimals)} USDT, expires ${m.expiresAt}, approved by ${m.approvedBy} at ${m.approvedAt}\n  plan hash ${m.planHash}`
      : "Mandate: none, nothing may be sent",
  ];
  const funded = (job.funding ?? []).map(
    (f) =>
      `Funded ${formatUnits(f.amount, job.usdtDecimals)} USDT from the owner's Altana wallet ${f.from}: ${CELOSCAN}${f.hash}` +
      (f.tag !== undefined ? `  tag ${f.tag?.join(",") ?? "not found"}` : ""),
  );
  const open = job.lines.filter((l) => !["paid", "refused"].includes(l.status));
  const tail = [
    `Paid ${paid.length} of ${total} lines. Spent ${formatUnits(spent, job.usdtDecimals)} USDT.`,
    ...(unsent ? [`${unsent} line(s) never reached the chain and are not shown.`] : []),
    open.length ? `${open.length} line(s) not paid, see notes above. Gas is paid in CELO and not included.` : "Gas is paid in CELO and not included.",
  ];
  return [...head, ...funded, "", ...job.lines.map((l) => lineBlock(job, l)), "", ...tail].join("\n");
}
