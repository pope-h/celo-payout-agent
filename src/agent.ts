import { formatUnits } from "viem";
import { assertWithinMandate, MandateError } from "./mandate.js";
import { saveJob, loadJob } from "./store.js";
import { isFresh, ratePerUnit, type FirmQuote } from "./textile.js";
import { TOKENS } from "./tokens.js";
import type { Job, Line, Rails } from "./types.js";

export interface RunOptions {
  retryDelayMs?: number;
  log?: (msg: string) => void;
}

const running = new Set<string>();
// Cancel requests for runs in progress. The run owns the job record while it
// is running, so it applies the cancel itself rather than racing a writer.
const cancelRequests = new Set<string>();

// Stops every line nothing has been sent for. A line already on chain
// (converting or paying) finishes, because stopping it halfway would leave
// USDT converted and nobody paid.
export function cancelLines(job: Job, now = Date.now()): number {
  let n = 0;
  for (const l of job.lines) {
    if (l.status === "planned" || l.status === "failed") {
      l.status = "cancelled";
      l.error = undefined;
      n++;
    }
  }
  job.cancelledAt ??= new Date(now).toISOString();
  return n;
}

export const isRunning = (id: string) => running.has(id);
export function requestCancel(id: string): void {
  cancelRequests.add(id);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Pays every approved line. Safe to call again after a crash or a replay:
// a line is only ever swapped once and only ever paid once. Anything
// ambiguous becomes needs_review and is never retried automatically.
export async function runJob(id: string, rails: Rails, opts: RunOptions = {}): Promise<Job> {
  if (running.has(id)) throw new Error("Job is already running");
  running.add(id);
  cancelRequests.delete(id);
  const log = opts.log ?? (() => {});
  try {
    const job = loadJob(id);
    if (!job.mandate) throw new MandateError("no approved mandate");
    if (job.cancelledAt) return job;
    if (!(await fund(job, rails, log))) return job;
    for (const line of job.lines) {
      if (cancelRequests.has(id) && !job.cancelledAt) {
        log(`cancelled by the owner: ${cancelLines(job, rails.now())} payout(s) stopped before anything was sent`);
        saveJob(job);
      }
      if (["paid", "refused", "needs_review", "cancelled"].includes(line.status)) continue;
      try {
        await processLine(job, line, rails, opts.retryDelayMs ?? 1500, log);
      } catch (e) {
        // Unexpected error. If a broadcast may have happened, hold for review.
        const unsafe = line.status === "submitting_swap" || line.status === "submitting_transfer";
        line.status = unsafe ? "needs_review" : "failed";
        line.error = (e as Error).message;
      }
      saveJob(job);
      log(`line ${line.index}: ${line.status}${line.error ? ` (${line.error})` : ""}`);
    }
    return job;
  } finally {
    running.delete(id);
    cancelRequests.delete(id);
  }
}

// Pulls what the rest of the plan may spend from the owner's Altana wallet,
// before any quote. Only lines that still need a swap count. If the pull
// fails nothing has been sent, so those lines fail and can be retried.
async function fund(job: Job, rails: Rails, log: (m: string) => void): Promise<boolean> {
  const toSwap = job.lines.filter((l) => l.status === "planned" || l.status === "failed");
  if (!rails.fund || toSwap.length === 0) return true;
  const m = job.mandate!;
  const needed = m.capUsdt - m.spentUsdt;
  if (needed <= 0n) return true;
  log("checking the agent's float against the plan");
  try {
    const f = await rails.fund(needed);
    if (f) {
      // The relay sends the pull, so read its tag back from the chain like
      // any other transaction rather than trusting the client setting.
      const tag = await rails.tagOf(f.hash).catch(() => null);
      job.funding = [...(job.funding ?? []), { ...f, tag, at: new Date(rails.now()).toISOString() }];
      saveJob(job);
      log(`pulled ${formatUnits(f.amount, job.usdtDecimals)} USDT from the owner's Altana wallet ${f.hash}`);
    }
    return true;
  } catch (e) {
    for (const l of toSwap) fail(l, `funding: ${(e as Error).message}. Nothing was sent`);
    saveJob(job);
    log(`funding failed: ${(e as Error).message}`);
    return false;
  }
}

// Textile refuses a firm quote when it counts less free USDT in the taker
// than the trade costs. Seen live right after an earlier payout in the same
// run, with enough USDT on chain: the earlier trade still counts against the
// balance for a short while. So the agent waits and asks again first.
const isUsdtShort = (e: Error) => /does not hold enough of the sell token/i.test(e.message);
const USDT_SHORT =
  "usdt_short: Textile counted less free USDT in the agent than this payout costs, so nothing was sent for it. This usually clears within a minute of an earlier payout, retry it";

function fail(line: Line, reason: string): false {
  line.status = "failed";
  line.error = reason;
  return false;
}

async function processLine(job: Job, line: Line, rails: Rails, retryDelayMs: number, log: (m: string) => void) {
  line.error = undefined;

  if (line.status === "planned" || line.status === "failed") {
    if (!(await swap(job, line, rails, retryDelayMs, log))) return;
  } else if (line.status === "submitting_swap") {
    if (!line.swapHash) return hold(line, "swap may have been broadcast without a recorded hash, check the wallet on chain");
    await settleSwap(job, line, rails);
  }

  if (line.status === "swapped") {
    await pay(job, line, rails, log);
  } else if (line.status === "submitting_transfer") {
    if (!line.transferHash) return hold(line, "transfer may have been broadcast without a recorded hash, check the wallet on chain");
    await settleTransfer(line, rails);
  }
}

function hold(line: Line, reason: string) {
  line.status = "needs_review";
  line.error = reason;
}

async function swap(job: Job, line: Line, rails: Rails, retryDelayMs: number, log: (m: string) => void): Promise<boolean> {
  line.attempts += 1;
  log(`line ${line.index}: quoting ${line.symbol} on Textile`);
  let quote: FirmQuote | undefined;
  let reason = "";
  let shortTries = 0;
  for (let i = 0; i < 3 && !quote; i++) {
    let r: Awaited<ReturnType<Rails["quote"]>>;
    try {
      r = await rails.quote({ sellToken: TOKENS.USDT, buyToken: line.token, buyAmount: line.amountOut });
    } catch (e) {
      if (!isUsdtShort(e as Error)) throw e;
      // Four waits, about 30 s in all, then give up with a clear reason.
      if (++shortTries > 4) return fail(line, USDT_SHORT);
      log(`line ${line.index}: Textile still counts the agent's USDT as busy, waiting before asking again`);
      await sleep(retryDelayMs * 5);
      i--;
      continue;
    }
    if (r.status === "quoted") quote = r.quote;
    else {
      reason = r.reason;
      log(`line ${line.index}: no quote (${reason}), retrying`);
      await sleep(Math.min(r.retryAfterMs ?? retryDelayMs, 5_000));
    }
  }
  if (!quote) return fail(line, `no_quote: ${reason}. Try a smaller amount`);

  try {
    assertWithinMandate(job, line, quote, rails.now());
  } catch (e) {
    return fail(line, `mandate: ${(e as Error).message}`);
  }
  if (!isFresh(quote, 8_000, rails.now())) return fail(line, "stale_quote");

  try {
    line.approvalHash = await rails.ensureAllowance(quote);
  } catch (e) {
    return fail(line, `approval failed: ${(e as Error).message}`);
  }
  // A slow approval can eat the quote window. Never send on a lapsed quote.
  if (!isFresh(quote, 2_000, rails.now())) return fail(line, "quote expired during approval");

  // Last point before money moves: honour a cancel that arrived while quoting.
  if (cancelRequests.has(job.id)) {
    log(`cancelled by the owner: ${cancelLines(job, rails.now())} payout(s) stopped before anything was sent`);
    return false;
  }

  // Capture the rate, reserve the spend and record intent before broadcasting.
  line.quoteId = quote.rfqId;
  line.takerPays = quote.takerPays;
  line.feeAmount = quote.feeAmount;
  line.buyAmount = quote.buyAmount;
  line.quoteExpiresAt = quote.expiresAt.toISOString();
  line.rate = ratePerUnit(quote.buyAmount, line.decimals, quote.takerPays, job.usdtDecimals);
  job.mandate!.spentUsdt += quote.takerPays;
  line.status = "submitting_swap";
  line.swapHash = undefined;
  saveJob(job);
  log(`line ${line.index}: quote ${quote.rfqId} accepted at ${line.rate} ${line.symbol} per USDT, sending swap`);

  try {
    line.swapHash = await rails.sendSwap(quote);
  } catch (e) {
    hold(line, `swap send failed, outcome unknown: ${(e as Error).message}`);
    return false;
  }
  saveJob(job);
  log(`line ${line.index}: swap sent ${line.swapHash}`);
  await settleSwap(job, line, rails);
  return (line.status as string) === "swapped";
}

async function settleSwap(job: Job, line: Line, rails: Rails) {
  let r;
  try {
    r = await rails.confirmSwap(line.swapHash!, line.token);
  } catch (e) {
    return hold(line, `could not confirm swap ${line.swapHash}: ${(e as Error).message}`);
  }
  if (!r.ok) {
    // A reverted swap moved no funds, so release the reserved spend.
    job.mandate!.spentUsdt -= line.takerPays ?? 0n;
    line.revertedSwapHash = line.swapHash;
    line.swapHash = undefined;
    return fail(line, "swap reverted on chain");
  }
  line.received = r.received;
  line.swapTag = await rails.tagOf(line.swapHash!).catch(() => null);
  if (r.received < line.amountOut) return hold(line, "swap delivered less than planned");
  line.status = "swapped";
}

async function pay(job: Job, line: Line, rails: Rails, log: (m: string) => void) {
  line.status = "submitting_transfer";
  line.transferHash = undefined;
  saveJob(job);
  log(`line ${line.index}: paying ${line.recipient}`);
  try {
    line.transferHash = await rails.sendTransfer(line.token, line.recipient, line.amountOut);
  } catch (e) {
    return hold(line, `transfer send failed, outcome unknown: ${(e as Error).message}`);
  }
  await settleTransfer(line, rails);
}

async function settleTransfer(line: Line, rails: Rails) {
  let ok: boolean;
  try {
    ok = await rails.confirmTransfer(line.transferHash!, line.token, line.recipient, line.amountOut);
  } catch (e) {
    return hold(line, `could not confirm transfer ${line.transferHash}: ${(e as Error).message}`);
  }
  if (!ok) {
    // Funds are still in the wallet, so the next run retries only the transfer.
    line.status = "swapped";
    line.error = "transfer reverted on chain";
    line.transferHash = undefined;
    return;
  }
  line.transferTag = await rails.tagOf(line.transferHash!).catch(() => null);
  line.status = "paid";
  line.paidAt = new Date(rails.now()).toISOString();
}
