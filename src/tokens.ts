import { erc20Abi, type Address, type PublicClient } from "viem";

// Addresses only. Decimals differ across corridors (2, 6, 18) so they are
// always read from the contract, never written down here.
export const TOKENS = {
  USDT: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
  cNGN: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f",
  wBRL: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0",
  wARS: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D",
  IDRX: "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22",
} as const satisfies Record<string, Address>;

export type TokenSymbol = keyof typeof TOKENS;

export function tokenAddress(symbol: string): Address | undefined {
  return (TOKENS as Record<string, Address>)[symbol];
}

export function symbolOf(address: string): string | undefined {
  const a = address.toLowerCase();
  return Object.entries(TOKENS).find(([, v]) => v.toLowerCase() === a)?.[0];
}

const cache = new Map<string, number>();

export async function readDecimals(
  client: Pick<PublicClient, "readContract">,
  token: Address,
): Promise<number> {
  const key = token.toLowerCase();
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const d = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "decimals",
  });
  cache.set(key, d);
  return d;
}
