import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { cancelLines, requestCancel, runJob } from "../src/agent.js";
import { approve } from "../src/mandate.js";
import { parseIntent } from "../src/plan.js";
import { renderReceipt, toPublic } from "../src/receipt.js";
import { loadJob, saveJob } from "../src/store.js";
import type { FirmQuote } from "../src/textile.js";
import { TOKENS } from "../src/tokens.js";
import type { Job, Rails } from "../src/types.js";

const ADA = "0x1111111111111111111111111111111111111111" as const;
const BOB = "0x2222222222222222222222222222222222222222" as const;
const NOW = 1_800_000_000_000;

beforeEach(() => {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "payout-"));
});

function job(lines: { who: `0x${string}`; usdt: bigint; out: bigint }[]): Job {
  return {
    id: "abcd1234",
    text: "test",
    createdAt: new Date(NOW).toISOString(),
    usdtDecimals: 6,
    slippageBps: 100,
    lines: lines.map((l, index) => ({
      index,
      recipient: l.who,
      symbol: "cNGN",
      token: TOKENS.cNGN,
      decimals: 6,
      amountOut: l.out,
      estUsdt: l.usdt,
      status: "planned" as const,
      attempts: 0,
    })),
  };
}

function quoteFor(usdt: bigint, out: bigint): FirmQuote {
  return {
    rfqId: "rfq_1", claimToken: "c", sellAmount: usdt, buyAmount: out, feeAmount: 100n,
    takerPays: usdt, rateRay: 1n, expiresAt: new Date(NOW + 60_000), orderDeadline: new Date(NOW + 60_000),
    reactor: ADA, taker: BOB,
    approval: { to: TOKENS.USDT, data: "0x", value: 0n, chainId: 42220 },
    swap: { to: ADA, data: "0x", value: 0n, chainId: 42220 },
  };
}

// Fake chain. Counts what it was asked to send.
function fakeRails(over: Partial<Rails> = {}, price = 1_000_000n) {
  const calls = { swaps: 0, transfers: 0 };
  const rails: Rails = {
    async quote(req) {
      return { status: "quoted", quote: quoteFor(price, req.buyAmount ?? 0n) };
    },
    async ensureAllowance() { return undefined; },
    async sendSwap() { calls.swaps++; return `0x${"a".repeat(63)}${calls.swaps}`; },
    async confirmSwap() { return { ok: true, received: 1_500_000_000n }; },
    async sendTransfer() { calls.transfers++; return `0x${"b".repeat(63)}${calls.transfers}`; },
    async confirmTransfer() { return true; },
    async tagOf() { return ["celo_test"]; },
    now: () => NOW,
    ...over,
  };
  return { rails, calls };
}

const approved = (j: Job, capUsdt?: bigint) => {
  approve(j, { approvedBy: "owner", ttlMinutes: 30, capUsdt, now: NOW });
  saveJob(j);
  return j;
};
const opts = { retryDelayMs: 0 };

describe("runJob", () => {
  it("pays every approved line and records the captured rate", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]));
    const { rails, calls } = fakeRails();
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines.map((l) => l.status)).toEqual(["paid", "paid"]);
    expect(calls).toEqual({ swaps: 2, transfers: 2 });
    expect(done.lines[0]?.rate).toBe("1500.000000");
    expect(renderReceipt(done)).toContain("Rate captured: 1 USDT = 1500.000000 cNGN");
  });

  it("does not pay twice when the run is replayed", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    const { rails, calls } = fakeRails();
    await runJob("abcd1234", rails, opts);
    await runJob("abcd1234", rails, opts);
    expect(calls).toEqual({ swaps: 1, transfers: 1 });
  });

  it("refuses to spend past the cap", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]), 1_500_000n);
    const { rails, calls } = fakeRails();
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines.map((l) => l.status)).toEqual(["paid", "failed"]);
    expect(done.lines[1]?.error).toContain("spending cap");
    expect(calls.swaps).toBe(1);
  });

  it("refuses a plan edited after approval", async () => {
    const j = approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    j.lines[0]!.amountOut = 9_999_000_000n; // someone edits the file
    saveJob(j);
    const { rails, calls } = fakeRails();
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines[0]?.status).toBe("failed");
    expect(done.lines[0]?.error).toContain("changed after approval");
    expect(calls.swaps).toBe(0);
  });

  it("refuses after the mandate expires", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    const { rails, calls } = fakeRails({ now: () => NOW + 31 * 60_000 });
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines[0]?.error).toContain("expired");
    expect(calls.swaps).toBe(0);
  });

  it("fails a line with no quote, keeps going, and can retry later without a double pay", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]));
    let n = 0;
    const { rails, calls } = fakeRails({
      async quote(req) {
        n++;
        if (n <= 3) return { status: "no_quote", reason: "no_maker" };
        return { status: "quoted", quote: quoteFor(1_000_000n, req.buyAmount ?? 0n) };
      },
    });
    const first = await runJob("abcd1234", rails, opts);
    expect(first.lines[0]?.status).toBe("failed");
    expect(first.lines[0]?.error).toContain("smaller");
    expect(first.lines[1]?.status).toBe("paid");
    const second = await runJob("abcd1234", rails, opts);
    expect(second.lines.map((l) => l.status)).toEqual(["paid", "paid"]);
    expect(calls).toEqual({ swaps: 2, transfers: 2 });
  });

  it("holds for review when a swap send is ambiguous and never retries it", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    const { rails, calls } = fakeRails({ async sendSwap() { throw new Error("rpc timeout"); } });
    const first = await runJob("abcd1234", rails, opts);
    expect(first.lines[0]?.status).toBe("needs_review");
    const again = fakeRails();
    const second = await runJob("abcd1234", again.rails, opts);
    expect(second.lines[0]?.status).toBe("needs_review");
    expect(again.calls.swaps).toBe(0);
    expect(calls.transfers).toBe(0);
  });

  it("after a reverted swap, releases the reserved spend and allows a retry", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]), 1_100_000n);
    let first = true;
    const { rails } = fakeRails({
      async confirmSwap() {
        if (first) { first = false; return { ok: false, received: 0n }; }
        return { ok: true, received: 1_500_000_000n };
      },
    });
    const r1 = await runJob("abcd1234", rails, opts);
    expect(r1.lines[0]?.status).toBe("failed");
    expect(r1.mandate?.spentUsdt).toBe(0n);
    const r2 = await runJob("abcd1234", rails, opts);
    expect(r2.lines[0]?.status).toBe("paid");
  });

  it("resumes a swapped line by paying only, without swapping again", async () => {
    const j = approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    j.lines[0]!.status = "swapped";
    j.lines[0]!.swapHash = `0x${"c".repeat(64)}`;
    j.lines[0]!.received = 1_500_000_000n;
    saveJob(j);
    const { rails, calls } = fakeRails();
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines[0]?.status).toBe("paid");
    expect(calls).toEqual({ swaps: 0, transfers: 1 });
  });

  it("will not run without a mandate", async () => {
    saveJob(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    await expect(runJob("abcd1234", fakeRails().rails, opts)).rejects.toThrow("mandate");
  });
});

describe("parseIntent", () => {
  it("reads labels, commas and aliases", () => {
    const r = parseIntent(`Pay Ada ${ADA} 50,000 NGN; Bruno ${BOB} 12.5 brl`);
    expect(r.errors).toEqual([]);
    expect(r.lines).toMatchObject([
      { label: "Ada", recipient: ADA, amount: "50000", currency: "NGN" },
      { label: "Bruno", recipient: BOB, amount: "12.5", currency: "brl" },
    ]);
  });
  it("reports lines it cannot read instead of guessing", () => {
    const r = parseIntent("pay Ada 500 NGN");
    expect(r.lines).toEqual([]);
    expect(r.errors[0]).toContain("No wallet address");
  });
});

describe("store", () => {
  it("round-trips bigint amounts exactly", () => {
    const j = job([{ who: ADA, usdt: 1n, out: 123456789012345678901234567890n }]);
    saveJob(j);
    expect(loadJob("abcd1234").lines[0]?.amountOut).toBe(123456789012345678901234567890n);
  });
});

describe("public receipt", () => {
  it("shows only what reached the chain, with no names or request text", async () => {
    const j = job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]);
    j.text = "Ada secret-note 1500 NGN";
    j.lines[0]!.label = "Ada";
    approved(j, 1_500_000n);
    const done = await runJob("abcd1234", fakeRails().rails, opts);
    expect(done.lines.map((l) => l.status)).toEqual(["paid", "failed"]);

    const pub = toPublic(done);
    expect(pub.text).toBe("");
    expect(pub.lines.map((l) => l.recipient)).toEqual([ADA]);
    expect(pub.lines[0]?.label).toBeUndefined();

    const text = renderReceipt(done, { publicView: true });
    expect(text).not.toContain("secret-note");
    expect(text).not.toContain("Ada");
    expect(text).not.toContain(BOB);
    expect(text).toContain("1 line(s) never reached the chain");
    expect(text).toContain("Paid 1 of 2 lines");
  });
});

describe("funding from the owner's Altana wallet", () => {
  const FUND_HASH = `0x${"f".repeat(64)}` as const;

  it("pulls the plan's remaining cap before quoting, and records it", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]), 2_000_000n);
    const asked: bigint[] = [];
    const { rails, calls } = fakeRails({
      async fund(needed) { asked.push(needed); return { hash: FUND_HASH, amount: needed, from: BOB }; },
    });
    const done = await runJob("abcd1234", rails, opts);
    expect(asked).toEqual([2_000_000n]);
    expect(done.funding?.[0]).toMatchObject({ hash: FUND_HASH, amount: 2_000_000n, from: BOB, tag: ["celo_test"] });
    expect(done.lines[0]?.status).toBe("paid");
    expect(calls.swaps).toBe(1);
  });

  it("sends nothing when the pull fails, and the lines can be retried", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]));
    const { rails, calls } = fakeRails({ async fund() { throw new Error("daily limit reached"); } });
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines.map((l) => l.status)).toEqual(["failed", "failed"]);
    expect(done.lines[0]?.error).toMatch(/funding: daily limit reached. Nothing was sent/);
    expect(calls).toEqual({ swaps: 0, transfers: 0 });

    const ok = fakeRails({ async fund() { return undefined; } });
    const retried = await runJob("abcd1234", ok.rails, opts);
    expect(retried.lines.map((l) => l.status)).toEqual(["paid", "paid"]);
  });

  const SHORT = "Textile error: Your wallet does not hold enough of the sell token to settle this trade";

  it("waits and asks again when Textile still counts the USDT as busy", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]));
    let n = 0;
    const { rails, calls } = fakeRails({
      async quote(req) {
        n++;
        if (n === 2 || n === 3) throw new Error(SHORT);
        return { status: "quoted", quote: quoteFor(1_000_000n, req.buyAmount ?? 0n) };
      },
    });
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines.map((l) => l.status)).toEqual(["paid", "paid"]);
    expect(calls.swaps).toBe(2);
  });

  it("gives up with a clear reason, sends nothing, and the retry pays only that line", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]));
    let n = 0;
    const { rails, calls } = fakeRails({
      async quote(req) {
        if (n++ >= 1) throw new Error(SHORT);
        return { status: "quoted", quote: quoteFor(1_000_000n, req.buyAmount ?? 0n) };
      },
    });
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines.map((l) => l.status)).toEqual(["paid", "failed"]);
    expect(done.lines[1]?.error).toMatch(/^usdt_short: .*nothing was sent/);
    expect(calls.swaps).toBe(1);

    const again = fakeRails();
    const retried = await runJob("abcd1234", again.rails, opts);
    expect(retried.lines.map((l) => l.status)).toEqual(["paid", "paid"]);
    expect(again.calls.swaps).toBe(1);
  });

  it("does not pull again once every line is swapped or paid", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    let pulls = 0;
    const { rails } = fakeRails({ async fund() { pulls++; return undefined; } });
    await runJob("abcd1234", rails, opts);
    await runJob("abcd1234", rails, opts);
    expect(pulls).toBe(1);
  });
});

describe("cancelling a plan", () => {
  it("cancels a draft so it can never be approved", async () => {
    const j = job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]);
    expect(cancelLines(j, NOW)).toBe(1);
    expect(j.lines[0]?.status).toBe("cancelled");
    expect(() => approve(j, { approvedBy: "owner", ttlMinutes: 30, now: NOW })).toThrow(/cancelled/);
  });

  it("stops the payouts that have not started, and lets the one on chain finish", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }, { who: BOB, usdt: 1_000_000n, out: 1_500_000_000n }]));
    const { rails, calls } = fakeRails({
      // The owner presses cancel while the first payment is being sent.
      async sendTransfer() { requestCancel("abcd1234"); calls.transfers++; return `0x${"b".repeat(63)}1`; },
    });
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines.map((l) => l.status)).toEqual(["paid", "cancelled"]);
    expect(done.cancelledAt).toBeDefined();
    expect(calls).toEqual({ swaps: 1, transfers: 1 });
  });

  it("honours a cancel that arrives while quoting, before any swap is sent", async () => {
    approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    const { rails, calls } = fakeRails({
      async quote(req) { requestCancel("abcd1234"); return { status: "quoted", quote: quoteFor(1_000_000n, req.buyAmount ?? 0n) }; },
    });
    const done = await runJob("abcd1234", rails, opts);
    expect(done.lines[0]?.status).toBe("cancelled");
    expect(done.mandate?.spentUsdt).toBe(0n);
    expect(calls.swaps).toBe(0);
  });

  it("does nothing when a cancelled plan is run again", async () => {
    const j = approved(job([{ who: ADA, usdt: 1_000_000n, out: 1_500_000_000n }]));
    cancelLines(j, NOW);
    saveJob(j);
    const { rails, calls } = fakeRails();
    await runJob("abcd1234", rails, opts);
    expect(calls).toEqual({ swaps: 0, transfers: 0 });
  });
});
