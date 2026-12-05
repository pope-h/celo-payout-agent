// The owner's side of the Altana allowance. Run it on the owner's machine:
// the admin key never goes to the server. Nothing is broadcast without --send.
//
//   node --env-file=.env --import tsx scripts/altana.ts wallet
//       the owner's Altana wallet address and balances (fund it here)
//   node --env-file=.env --import tsx scripts/altana.ts grant --limit 20 --days 7 [--send]
//       let the agent's key move up to 20 USDT a day from that wallet, for 7 days
//   node --env-file=.env --import tsx scripts/altana.ts revoke [--send]
//   node --env-file=.env --import tsx scripts/altana.ts status
//
// ALTANA_ADMIN_KEY in .env is the owner's own key, provided by the owner.
import { signerFromPrivateKey } from "@altananetwork/sdk";
import { createPublicClient, erc20Abi, formatUnits, http, isHex, parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { allowance, altanaClient, clearSession, loadSession, saveSession } from "../src/altana.js";
import { agentKey, celoRpcUrl } from "../src/config.js";
import { TOKENS, readDecimals } from "../src/tokens.js";

const [cmd] = process.argv.slice(2);
const flag = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const send = process.argv.includes("--send");
const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

const raw = (process.env.ALTANA_ADMIN_KEY ?? "").trim();
const adminKey = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
if (!isHex(adminKey) || adminKey.length !== 66) {
  console.log("Set ALTANA_ADMIN_KEY in .env to the owner's own 32-byte hex key (never the agent key).");
  process.exit(1);
}
const agent = privateKeyToAccount(agentKey()).address;
if (privateKeyToAccount(adminKey).address === agent) {
  console.log("ALTANA_ADMIN_KEY must be the owner's key, not the agent's. The point is that the agent cannot grant itself more.");
  process.exit(1);
}

const pub = createPublicClient({ chain: celo, transport: http(celoRpcUrl()) });

// Altana upgrades the admin account in place with one authorization signed
// for every chain at nonce 0, so a key that has ever sent a transaction is
// refused by the relay. Catch that here with a clear message. Once upgraded
// the account has code, and its later nonces are Altana's own.
{
  const addr = privateKeyToAccount(adminKey).address;
  const [nonce, code] = await Promise.all([pub.getTransactionCount({ address: addr }), pub.getCode({ address: addr })]);
  if (nonce > 0 && (!code || code === "0x")) {
    console.log(`ALTANA_ADMIN_KEY's account ${addr} has already sent ${nonce} transaction(s) on Celo.`);
    console.log("Altana needs a fresh account as the admin: create a new one, fund it, and put its key in .env.");
    process.exit(1);
  }
}

const client = await altanaClient();
const admin = signerFromPrivateKey(adminKey);
// Counterfactual: registers the address with the relay, no transaction.
const wallet = await client.createWallet({ signer: admin });
const usdtDec = await readDecimals(pub, TOKENS.USDT);

async function balances() {
  const [celoBal, usdt] = await Promise.all([
    pub.getBalance({ address: wallet.address }),
    pub.readContract({ address: TOKENS.USDT, abi: erc20Abi, functionName: "balanceOf", args: [wallet.address] }),
  ]);
  console.log(`owner's Altana wallet ${wallet.address}`);
  console.log(`  CELO ${formatUnits(celoBal, 18)}   USDT ${formatUnits(usdt, usdtDec)}`);
  console.log(`agent key (the session key) ${agent}`);
}

if (cmd === "wallet") {
  await balances();
  console.log("\nFund this wallet with the treasury USDT, plus CELO for the one time key registration (see grant).");
} else if (cmd === "status") {
  await balances();
  const a = allowance();
  console.log("\nallowance", a ? JSON.stringify(a, big, 2) : "none saved here (data/altana-session.json)");
} else if (cmd === "grant") {
  const limit = parseUnits(flag("limit") ?? "20", usdtDec);
  const days = Number(flag("days") ?? 7);
  if (!Number.isFinite(days) || days <= 0 || days > 90) throw new Error("--days must be 1 to 90");
  // Only transfer on USDT, only up to the daily limit, only until expiry.
  const permissions = {
    calls: [{ to: TOKENS.USDT, signature: "transfer(address,uint256)" }],
    spend: [{ limit, period: "day" as const, token: TOKENS.USDT }],
  };
  const expiry = Math.floor(Date.now() / 1000) + Math.round(days * 86400);
  const sessionSigner = signerFromPrivateKey(agentKey());
  await balances();
  console.log(`\ngrant: transfer on USDT only, up to ${formatUnits(limit, usdtDec)} USDT a day, until ${new Date(expiry * 1000).toISOString()}`);
  const quote = await client.quoteGrantSession({ wallet, signer: admin, permissions, expiry, sessionSigner, feeToken: TOKENS.USDT });
  console.log("quote", JSON.stringify(quote, big, 2));
  if (!send) {
    console.log("\nDry run. Add --send to grant.");
    process.exit(0);
  }
  const line = quote.lines?.[0];
  const session = await client.grantSession({
    wallet,
    signer: admin,
    permissions,
    expiry,
    sessionSigner,
    feeToken: TOKENS.USDT,
    ...(line ? { expectedCost: { chainId: line.chainId, token: line.feeToken, amount: BigInt(line.needed ?? line.value) } } : {}),
  });
  await saveSession(session);
  console.log("granted", JSON.stringify({ wallet: session.walletAddress, publicKey: session.publicKey, legs: (session as any).legs }, big, 2));
  console.log("\nSaved data/altana-session.json (no key inside). Copy it to the server's data volume.");
} else if (cmd === "revoke") {
  const session = await loadSession();
  if (!session) throw new Error("no saved session to revoke");
  const quote = await client.quoteRevokeSession({ wallet, signer: admin, session });
  console.log("quote", JSON.stringify(quote, big, 2));
  if (!send) {
    console.log("\nDry run. Add --send to revoke. The key stops working at once and cannot be re-enabled.");
    process.exit(0);
  }
  const r = await client.revokeSession({ wallet, signer: admin, session });
  console.log("revoked", JSON.stringify(r, big, 2));
  clearSession();
  console.log("Removed the local session file. Remove it from the server too.");
} else {
  console.log("Usage: altana.ts wallet | status | grant --limit <USDT a day> --days <n> [--send] | revoke [--send]");
}
