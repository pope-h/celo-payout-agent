// Unsigned depth check and preview. Needs no key and no wallet.
// Usage: npm run preview -- cNGN 1
import { createPublicClient, http, formatUnits, parseUnits } from "viem";
import { celo } from "viem/chains";
import { celoRpcUrl } from "../src/config.js";
import { TOKENS, readDecimals, tokenAddress } from "../src/tokens.js";
import { checkDepth, findPair, getLevels, preview, ratePerUnit } from "../src/textile.js";

const [sym = "cNGN", amt = "1"] = process.argv.slice(2);
const buy = tokenAddress(sym);
if (!buy) throw new Error(`Unknown token ${sym}`);

const client = createPublicClient({ chain: celo, transport: http(celoRpcUrl()) });
const [sd, bd] = await Promise.all([readDecimals(client, TOKENS.USDT), readDecimals(client, buy)]);
const sellAmount = parseUnits(amt, sd);

const pair = findPair(await getLevels(), TOKENS.USDT, buy);
const depth = checkDepth(pair, sellAmount);
console.log("decimals", { USDT: sd, [sym]: bd });
if (pair) console.log("depth", formatUnits(pair.minSell, sd), "to", formatUnits(pair.maxSell, sd), "USDT");
if (!depth.ok) {
  console.log("refused:", depth.reason);
  process.exit(1);
}
const p = await preview({ sellToken: TOKENS.USDT, buyToken: buy, sellAmount });
if (p.status !== "preview" || !p.buyAmount) {
  console.log("no quote:", p.reason);
  process.exit(1);
}
console.log(`${amt} USDT -> ${formatUnits(p.buyAmount, bd)} ${sym}`);
console.log("rate", ratePerUnit(p.buyAmount, bd, sellAmount, sd), "fee(base units)", p.feeAmount);
