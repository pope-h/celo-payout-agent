import { describe, expect, it } from "vitest";
import { checkDepth, isFresh, ratePerUnit, type FirmQuote, type PairLevels } from "../src/textile.js";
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
