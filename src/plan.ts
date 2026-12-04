import { randomBytes } from "node:crypto";
import { getAddress, isAddress, parseUnits, zeroAddress, type Address, type PublicClient } from "viem";
import { matchContact, type Contact } from "./contacts.js";
import { checkDepth, findPair, getLevels, preview } from "./textile.js";
import { TOKENS, readDecimals, tokenAddress } from "./tokens.js";
import type { Job, Line } from "./types.js";

// Currency codes people say, mapped to the token symbol we trade.
const ALIASES: Record<string, string> = {
  NGN: "cNGN", CNGN: "cNGN",
  BRL: "wBRL", WBRL: "wBRL",
  ARS: "wARS", WARS: "wARS",
  IDR: "IDRX", IDRX: "IDRX",
};

export interface RawLine {
  label?: string;
  recipient: string;
  currency: string; // as written
  amount: string; // decimal string, never a number
}

// Turns "Pay Ada 0x... 50,000 NGN" or, with a saved contact, "Ada 50,000 NGN"
// lines into raw lines. This is the only place free text is read. It decides
// nothing about money: every line is validated and priced again in buildJob,
// and the human approves the result.
export function parseIntent(text: string, contacts: Contact[] = []): { lines: RawLine[]; errors: string[] } {
  const lines: RawLine[] = [];
  const errors: string[] = [];
  for (const chunk of text.split(/[\n;]+/).map((s) => s.trim()).filter(Boolean)) {
    const addr = chunk.match(/0x[a-fA-F0-9]{40}/)?.[0];
    if (!addr) {
      const hit = matchContact(chunk, contacts);
      if (!hit) {
        errors.push(`No wallet address or saved contact in: "${chunk}"`);
        continue;
      }
      const amount = hit.rest.match(/(?<![\w.])\d[\d,]*(?:\.\d+)?/)?.[0]?.replace(/,/g, "");
      if (!amount) {
        errors.push(`No amount in: "${chunk}"`);
        continue;
      }
      const words = hit.rest.match(/\b[A-Za-z]{3,5}\b/g) ?? [];
      // A named currency wins, then the contact's usual one. An unknown word
      // is passed on only so the refusal can say what was asked for.
      const currency = words.find((w) => ALIASES[w.toUpperCase()]) ?? hit.contact.currency ?? words[0] ?? "";
      lines.push({ label: hit.contact.name, recipient: hit.contact.address, currency, amount });
      continue;
    }
    const [before = "", after = ""] = chunk.split(addr);
    const amount = after.match(/(?<![\w.])\d[\d,]*(?:\.\d+)?/)?.[0]?.replace(/,/g, "");
    const currency = (after.match(/\b[A-Za-z]{3,5}\b/g) ?? []).find((w) => ALIASES[w.toUpperCase()]);
    if (!amount) {
      errors.push(`No amount in: "${chunk}"`);
      continue;
    }
    const label = before.replace(/\b(pay|send|to)\b/gi, "").replace(/[^\w .-]/g, "").trim() || undefined;
    lines.push({ label, recipient: addr, currency: currency ?? after.match(/\b[A-Za-z]{3,5}\b/)?.[0] ?? "", amount });
  }
  return { lines, errors };
}

const refused = (index: number, raw: RawLine, reason: string): Line => ({
  index,
  label: raw.label,
  recipient: isAddress(raw.recipient, { strict: false }) ? (raw.recipient as Address) : zeroAddress,
  symbol: raw.currency,
  token: zeroAddress,
  decimals: 0,
  amountOut: 0n,
  status: "refused",
  refusal: reason,
  attempts: 0,
});

// Validates and prices every line against live depth. A corridor that
// cannot be filled is refused here, before the human sees a total.
export async function buildJob(
  text: string,
  raws: RawLine[],
  pub: Pick<PublicClient, "readContract">,
  slippageBps = 100,
): Promise<Job> {
  const levels = await getLevels();
  const usdtDecimals = await readDecimals(pub, TOKENS.USDT);
  const lines: Line[] = [];

  for (const [index, raw] of raws.entries()) {
    const symbol = ALIASES[raw.currency.toUpperCase()];
    const token = symbol ? tokenAddress(symbol) : undefined;
    if (!symbol || !token) {
      lines.push(refused(index, raw, `unsupported_currency: ${raw.currency || "none given"}`));
      continue;
    }
    const lower = raw.recipient === raw.recipient.toLowerCase();
    let recipient: Address;
    try {
      recipient = getAddress(raw.recipient);
      if (!lower && recipient !== raw.recipient) throw new Error("checksum");
    } catch {
      lines.push(refused(index, raw, "bad_address: checksum does not match"));
      continue;
    }
    if (recipient === zeroAddress) {
      lines.push(refused(index, raw, "bad_address: zero address"));
      continue;
    }
    const decimals = await readDecimals(pub, token);
    let amountOut: bigint;
    try {
      amountOut = parseUnits(raw.amount, decimals);
    } catch {
      lines.push(refused(index, raw, `bad_amount: ${raw.amount} (token has ${decimals} decimals)`));
      continue;
    }
    if (amountOut <= 0n) {
      lines.push(refused(index, raw, "bad_amount: must be above zero"));
      continue;
    }
    const base = { index, label: raw.label, recipient, symbol, token, decimals, amountOut, attempts: 0 };

    const pair = findPair(levels, TOKENS.USDT, token);
    const p = await preview({ sellToken: TOKENS.USDT, buyToken: token, buyAmount: amountOut });
    if (p.status !== "preview" || !p.takerPays) {
      lines.push({ ...base, status: "refused", refusal: `no_quote_at_size: ${p.reason ?? "no maker covers this amount, try smaller"}` });
      continue;
    }
    const depth = checkDepth(pair, p.takerPays);
    if (!depth.ok) {
      lines.push({ ...base, status: "refused", refusal: `depth_${depth.reason}: ${symbol} corridor cannot fill this size` });
      continue;
    }
    lines.push({ ...base, status: "planned", estUsdt: p.takerPays });
  }

  return {
    id: randomBytes(4).toString("hex"),
    text,
    createdAt: new Date().toISOString(),
    usdtDecimals,
    slippageBps,
    lines,
  };
}

export function estimatedTotal(job: Job): bigint {
  return job.lines.filter((l) => l.status === "planned").reduce((a, l) => a + (l.estUsdt ?? 0n), 0n);
}

// Default cap is the preview total plus the slippage buffer shown to the human.
export function defaultCap(job: Job): bigint {
  const t = estimatedTotal(job);
  return (t * BigInt(10_000 + job.slippageBps) + 9_999n) / 10_000n;
}
