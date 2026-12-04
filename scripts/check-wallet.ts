// Prints the agent address and balances. Never prints the key.
// Usage: node --env-file=.env --import tsx scripts/check-wallet.ts
import { createPublicClient, erc20Abi, formatUnits, http, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { agentKey, celoRpcUrl } from "../src/config.js";
import { TOKENS, readDecimals } from "../src/tokens.js";

const key = agentKey();
if (!isHex(key) || key.length !== 66) {
  console.log("AGENT_PRIVATE_KEY is not a 32-byte hex key (check for spaces, quotes or a seed phrase)");
  process.exit(1);
}
const account = privateKeyToAccount(key);
const client = createPublicClient({ chain: celo, transport: http(celoRpcUrl()) });

console.log("address", account.address);
const [chainId, celoBal] = await Promise.all([client.getChainId(), client.getBalance({ address: account.address })]);
console.log("chain", chainId, chainId === 42220 ? "(Celo mainnet)" : "(WRONG CHAIN)");
console.log("CELO", formatUnits(celoBal, 18));

for (const sym of ["USDT", "cNGN", "wBRL"] as const) {
  const [bal, dec] = await Promise.all([
    client.readContract({ address: TOKENS[sym], abi: erc20Abi, functionName: "balanceOf", args: [account.address] }),
    readDecimals(client, TOKENS[sym]),
  ]);
  console.log(sym, formatUnits(bal, dec));
}
