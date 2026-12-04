import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "@altananetwork/sdk";
import { encodeFunctionData, erc20Abi, parseEventLogs, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { appCode } from "./attribution.js";
import { agentKey } from "./config.js";
import { dataRoot } from "./contacts.js";
import { TOKENS } from "./tokens.js";

// The owner's treasury lives in an Altana smart agentic wallet. The owner
// grants the agent's own key a session that may only call transfer on USDT,
// up to a daily limit, until an expiry. The chain enforces all three, and the
// owner can revoke it in one transaction. Before a run the agent pulls only
// what that plan still needs, so a compromised server can never take more
// than the limit, and the agent holds no more than one plan's worth.

// The SDK costs about 80 MB once loaded, so the server loads it only when it
// actually pulls funds. The page reads the stored grant without it.
const sdk = () => import("@altananetwork/sdk");

export async function altanaClient() {
  const { CELO, createClient } = await sdk();
  return createClient({ chains: [CELO], appCode: appCode() });
}

const file = () => join(dataRoot(), "altana-session.json");

// The stored half of the grant, as serializeSession writes it: no key inside.
interface StoredSession {
  walletAddress: Address;
  publicKey: Hex;
  expiry: number;
  permissions: { spend?: { limit: string; period: string; token?: Address }[] };
}
const stored = (): StoredSession | undefined => (existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : undefined);

// The session key is the agent's own key, re-attached at load.
// deserializeSession refuses a key that does not match the stored one.
export async function loadSession(): Promise<Session | undefined> {
  const s = stored();
  if (!s) return undefined;
  const { deserializeSession, signerFromPrivateKey } = await sdk();
  return deserializeSession(s as never, signerFromPrivateKey(agentKey()));
}

export async function saveSession(session: Session): Promise<void> {
  const { serializeSession } = await sdk();
  mkdirSync(dataRoot(), { recursive: true });
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(serializeSession(session), null, 2));
  renameSync(tmp, file());
}

export const clearSession = () => rmSync(file(), { force: true });

export interface Allowance {
  wallet: Address;
  limit?: bigint; // USDT base units per period
  period?: string;
  expiresAt: string;
  expired: boolean;
}

export function allowance(): Allowance | undefined {
  const session = stored();
  if (!session) return undefined;
  const cap = session.permissions.spend?.find((s) => s.token?.toLowerCase() === TOKENS.USDT.toLowerCase());
  return {
    wallet: session.walletAddress,
    limit: cap ? BigInt(cap.limit) : undefined,
    period: cap?.period,
    expiresAt: new Date(session.expiry * 1000).toISOString(),
    expired: session.expiry * 1000 <= Date.now(),
  };
}

// Tops the agent up to `needed` USDT from the owner's Altana wallet. Returns
// nothing when no allowance is set up or the agent already holds enough.
// A pull that does not confirm throws, and the caller sends nothing.
// Only the two reads this needs, so any viem client for Celo fits.
interface ChainReader {
  readContract(args: { address: Address; abi: typeof erc20Abi; functionName: "balanceOf"; args: [Address] }): Promise<bigint>;
  waitForTransactionReceipt(args: { hash: Hex }): Promise<{ logs: readonly any[] }>;
}

export async function topUp(pub: ChainReader, needed: bigint): Promise<{ hash: Hex; amount: bigint; from: Address } | undefined> {
  if (!stored()) return undefined;
  const session = (await loadSession())!;
  if (session.expiry * 1000 <= Date.now()) throw new Error("the Altana allowance has expired, the owner must grant a new one");
  const agent = privateKeyToAccount(agentKey()).address;
  const have = await pub.readContract({ address: TOKENS.USDT, abi: erc20Abi, functionName: "balanceOf", args: [agent] });
  if (have >= needed) return undefined;
  const amount = needed - have;

  const r = await (await altanaClient()).execute({
    session,
    calls: [{ to: TOKENS.USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [agent, amount] }), value: 0n }],
    feeToken: TOKENS.USDT,
  });
  if (r.status !== "CONFIRMED" || !r.transactionHash) {
    throw new Error(`Altana pull did not confirm (${r.status}${r.transactionHash ? ` ${r.transactionHash}` : ""})`);
  }
  // Trust the chain, not the relay's word: find the transfer in the receipt.
  const receipt = await pub.waitForTransactionReceipt({ hash: r.transactionHash });
  const got = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs as any[] }).filter(
    (l) =>
      l.address.toLowerCase() === TOKENS.USDT.toLowerCase() &&
      l.args.from.toLowerCase() === session.walletAddress.toLowerCase() &&
      l.args.to.toLowerCase() === agent.toLowerCase(),
  );
  const moved = got.reduce((a, l) => a + l.args.value, 0n);
  if (moved < amount) throw new Error(`Altana pull moved ${moved} of ${amount} base units (${r.transactionHash})`);
  return { hash: r.transactionHash, amount: moved, from: session.walletAddress };
}
