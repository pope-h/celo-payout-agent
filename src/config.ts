import type { Address } from "viem";

export const CELO_CHAIN_ID = 42220;

// Read lazily so tests and scripts that only need public endpoints
// do not require a key to be present.
export function textileApiUrl(): string {
  return process.env.TEXTILE_API_URL ?? "https://api.textilecredit.com/v2";
}

export function celoRpcUrl(): string {
  return process.env.CELO_RPC_URL ?? "https://forno.celo.org";
}

export function agentKey(): `0x${string}` {
  const k = process.env.AGENT_PRIVATE_KEY;
  if (!k) throw new Error("AGENT_PRIVATE_KEY is not set");
  return (k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`;
}

export type { Address };
