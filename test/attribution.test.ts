import { fromDataSuffix } from "@celo/attribution-tags";
import { describe, expect, it } from "vitest";
import { withTag } from "../src/attribution.js";

describe("withTag", () => {
  it("keeps the call data and adds a readable tag", () => {
    const out = withTag("0xdeadbeef", "celo_000000000000");
    expect(out.startsWith("0xdeadbeef")).toBe(true);
    const suffix = `0x${out.slice(2 + 8)}` as `0x${string}`;
    expect(fromDataSuffix(suffix)?.codes).toEqual(["celo_000000000000"]);
  });
  it("refuses to tag twice", () => {
    const once = withTag("0xdeadbeef", "celo_000000000000");
    expect(() => withTag(once, "celo_000000000000")).toThrow();
  });
});
