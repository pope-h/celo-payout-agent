import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDepth, isFresh, preview, ratePerUnit, requestQuote, type FirmQuote, type PairLevels } from "../src/textile.js";
import { TOKENS } from "../src/tokens.js";

const pair = (min: bigint, max: bigint): PairLevels => ({
  sellToken: TOKENS.USDT,
  buyToken: TOKENS.cNGN,
  sellDecimals: 6,
  buyDecimals: 6,
  minSell: min,
  maxSell: max,
});

describe("checkDepth", () => {
  it("refuses a missing pair", () => {
    expect(checkDepth(undefined, 1n)).toMatchObject({ ok: false, reason: "no_pair" });
  });
  it("refuses a pair with no liquidity", () => {
    expect(checkDepth(pair(1_000_000n, 0n), 1_000_000n)).toMatchObject({ ok: false, reason: "no_liquidity" });
  });
  it("enforces min and max", () => {
    const p = pair(1_000_000n, 5_000_000n);
    expect(checkDepth(p, 999_999n)).toMatchObject({ reason: "below_min" });
    expect(checkDepth(p, 5_000_001n)).toMatchObject({ reason: "above_max" });
    expect(checkDepth(p, 5_000_000n)).toEqual({ ok: true });
  });
});

describe("ratePerUnit", () => {
  it("handles 6 to 6 decimals", () => {
    expect(ratePerUnit(1_448_965_957n, 6, 1_000_000n, 6)).toBe("1448.965957");
  });
  it("handles 6 to 18 decimals without float error", () => {
    expect(ratePerUnit(5_563_223_388_724_798_631n, 18, 1_000_000n, 6)).toBe("5.563223");
  });
  it("handles a 2 decimal token", () => {
    expect(ratePerUnit(1_600_000n, 2, 1_000_000n, 6)).toBe("16000.000000");
  });
});

describe("isFresh", () => {
  const q = { expiresAt: new Date(100_000) } as FirmQuote;
  it("rejects a quote inside the margin", () => {
    expect(isFresh(q, 5_000, 96_000)).toBe(false);
    expect(isFresh(q, 5_000, 90_000)).toBe(true);
  });
});

// The quote guards in requestQuote, against a stubbed Textile response. A
// quote is never trusted: each of these must be refused before any swap.
describe("requestQuote guards", () => {
  const TAKER = "0x376DCF3b73978bb4f5c37646483F247007e884FD" as const;
  const OTHER = "0x0000000000000000000000000000000000000001" as const;
  const sign = async () => "0x" as `0x${string}`;
  const tx = { to: TOKENS.USDT, data: "0x", value: "0", chainId: 42220 };
  const respond = (quote: Record<string, unknown>, swapValue = "0") => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
      data: {
        status: "quoted", rfqId: "rfq_test", claimToken: "c",
        quote: {
          sellAmount: "1000000", buyAmount: "1500000000", feeAmount: "200", takerPays: "1000200",
          rateRay: "1", expiresAt: new Date(Date.now() + 30_000).toISOString(),
          orderDeadline: new Date(Date.now() + 60_000).toISOString(),
          reactor: TOKENS.USDT, taker: TAKER, ...quote,
        },
        transactions: { approval: tx, swap: { ...tx, value: swapValue } },
      },
    }), { status: 200 }));
  };
  afterEach(() => vi.unstubAllGlobals());
  const buy = { sellToken: TOKENS.USDT, buyToken: TOKENS.cNGN, buyAmount: 1_500_000_000n };

  it("accepts a quote that matches the request", async () => {
    respond({});
    expect((await requestQuote(buy, TAKER, sign)).status).toBe("quoted");
  });
  it("refuses a quote that delivers less than requested", async () => {
    respond({ buyAmount: "1499999999" });
    await expect(requestQuote(buy, TAKER, sign)).rejects.toThrow(/below the requested amount/);
  });
  it("refuses a quote that costs more than the sell amount allowed", async () => {
    respond({ takerPays: "1000001" });
    await expect(requestQuote({ sellToken: TOKENS.USDT, buyToken: TOKENS.cNGN, sellAmount: 1_000_000n }, TAKER, sign)).rejects.toThrow(/exceeds requested sellAmount/);
  });
  it("refuses a quote made out to another taker", async () => {
    respond({ taker: OTHER });
    await expect(requestQuote(buy, TAKER, sign)).rejects.toThrow(/taker mismatch/);
  });
  it("refuses a swap that carries a non-zero value", async () => {
    respond({}, "1");
    await expect(requestQuote(buy, TAKER, sign)).rejects.toThrow(/non-zero swap value/);
  });
});

describe("preview", () => {
  afterEach(() => vi.unstubAllGlobals());
  const req = { sellToken: TOKENS.USDT, buyToken: TOKENS.cNGN, buyAmount: 1_500_000_000n };
  const stub = (data: unknown, status = 200) => {
    let body: any;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify(status === 200 ? { data } : { error: { message: "bad pair" } }), { status });
    });
    return () => body;
  };

  it("asks for exact output and reads base-unit strings as bigints", async () => {
    const sent = stub({ status: "preview", sellAmount: "1028754", buyAmount: "1500000000", feeAmount: "205", takerPays: "1028959" });
    const p = await preview(req);
    expect(sent()).toMatchObject({ chainId: 42220, buyAmount: "1500000000" });
    expect(sent().sellAmount).toBeUndefined();
    expect(p).toMatchObject({ status: "preview", takerPays: 1_028_959n, feeAmount: 205n, buyAmount: 1_500_000_000n });
  });
  it("passes a no-quote answer through with its reason", async () => {
    stub({ status: "no_quote", reason: "no_valid_quote" });
    expect(await preview(req)).toMatchObject({ status: "no_quote", reason: "no_valid_quote", takerPays: undefined });
  });
  it("turns an HTTP error into a TextileError", async () => {
    stub(null, 400);
    await expect(preview(req)).rejects.toThrow(/Textile error: bad pair/);
  });
});
