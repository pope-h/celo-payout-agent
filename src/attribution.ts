import { toDataSuffix } from "@celo/attribution-tags";
import type { Hex } from "viem";

// The code identifies this app on every counted transaction. It is set by
// the owner in .env and has no default, so a swap can never go out untagged
// or under the wrong code by accident.
export function appCode(): string {
  const c = process.env.ATTRIBUTION_CODE;
  if (!c) throw new Error("ATTRIBUTION_CODE is not set");
  return c;
}

// Append the tag after the ABI-encoded call. The contract ignores trailing
// bytes and indexers read the last tag, so only one suffix may be present.
export function withTag(data: Hex, code = appCode()): Hex {
  const suffix = toDataSuffix(code);
  if (data.toLowerCase().endsWith("80218021802180218021802180218021")) {
    throw new Error("Calldata already carries an attribution tag");
  }
  return `${data}${suffix.slice(2)}` as Hex;
}
