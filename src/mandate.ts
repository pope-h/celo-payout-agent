import { keccak256, toHex, type Hex } from "viem";
import { defaultCap } from "./plan.js";
import type { FirmQuote } from "./textile.js";
import type { Job, Line } from "./types.js";

export class MandateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MandateError";
  }
}

// Binds the approval to exactly these payouts. Change a recipient, a
// currency or an amount after approval and the hash no longer matches.
export function hashPlan(job: Job, capUsdt: bigint, expiresAt: string): Hex {
  const body = job.lines
    .filter((l) => l.status !== "refused")
    .map((l) => [l.recipient.toLowerCase(), l.symbol, l.amountOut.toString()]);
  return keccak256(toHex(JSON.stringify({ body, cap: capUsdt.toString(), expiresAt })));
}

export function approve(
  job: Job,
  opts: { approvedBy: string; ttlMinutes: number; capUsdt?: bigint; now?: number },
): Job {
  if (job.cancelledAt) throw new MandateError("This plan was cancelled. Create a new one");
  const live = job.lines.filter((l) => l.status === "planned");
  if (live.length === 0) throw new MandateError("Nothing to approve: every line was refused");
  if (job.mandate) throw new MandateError("Job already has a mandate. Create a new plan to change it");
  const capUsdt = opts.capUsdt ?? defaultCap(job);
  const expiresAt = new Date((opts.now ?? Date.now()) + opts.ttlMinutes * 60_000).toISOString();
  job.mandate = {
    capUsdt,
    spentUsdt: 0n,
    recipients: [...new Set(live.map((l) => l.recipient))],
    symbols: [...new Set(live.map((l) => l.symbol))],
    expiresAt,
    planHash: hashPlan(job, capUsdt, expiresAt),
    approvedAt: new Date(opts.now ?? Date.now()).toISOString(),
    approvedBy: opts.approvedBy,
  };
  return job;
}

// The single gate before any swap. Funds leave only if this passes.
export function assertWithinMandate(job: Job, line: Line, quote: FirmQuote, nowMs: number): void {
  const m = job.mandate;
  if (!m) throw new MandateError("no approved mandate");
  if (job.cancelledAt) throw new MandateError("the owner cancelled this plan");
  if (nowMs >= Date.parse(m.expiresAt)) throw new MandateError("mandate expired");
  if (hashPlan(job, m.capUsdt, m.expiresAt) !== m.planHash)
    throw new MandateError("plan was changed after approval");
  if (!m.recipients.some((r) => r.toLowerCase() === line.recipient.toLowerCase()))
    throw new MandateError("recipient is not in the mandate");
  if (!m.symbols.includes(line.symbol)) throw new MandateError("currency is not in the mandate");
  if (quote.buyAmount < line.amountOut) throw new MandateError("quote delivers less than the planned amount");
  if (m.spentUsdt + quote.takerPays > m.capUsdt) throw new MandateError("would exceed the spending cap");
}
