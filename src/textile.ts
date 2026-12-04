import { randomBytes } from "node:crypto";
import { getAddress, toHex, type Address, type Hex } from "viem";
import { CELO_CHAIN_ID, textileApiUrl } from "./config.js";

export class TextileError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "TextileError";
  }
}

// Amounts are base-unit strings or bigint on our side. Never JS numbers.
export interface PairLevels {
  sellToken: Address;
  buyToken: Address;
  sellDecimals: number;
  buyDecimals: number;
  minSell: bigint;
  maxSell: bigint;
}

// Exact-input (sellAmount) or exact-output (buyAmount). Payouts use
// exact-output so the recipient gets the stated amount of local currency.
export type QuoteRequest = { sellToken: Address; buyToken: Address } & (
  | { sellAmount: bigint; buyAmount?: undefined }
  | { buyAmount: bigint; sellAmount?: undefined }
);

export interface Preview {
  status: "preview" | "no_quote";
  reason?: string;
  sellAmount?: bigint;
  buyAmount?: bigint;
  feeAmount?: bigint;
  takerPays?: bigint;
  availableSellAmount?: bigint;
}

export interface TxData {
  to: Address;
  data: Hex;
  value: bigint;
  chainId: number;
}

export interface FirmQuote {
  rfqId: string;
  claimToken: string;
  sellAmount: bigint;
  buyAmount: bigint;
  feeAmount: bigint;
  takerPays: bigint;
  rateRay: bigint;
  expiresAt: Date;
  orderDeadline: Date;
  reactor: Address;
  taker: Address;
  approval: TxData;
  swap: TxData;
}

export type FirmResult =
  | { status: "quoted"; quote: FirmQuote }
  | { status: "no_quote"; reason: string; retryAfterMs?: number };

export type SignTypedData = (args: {
  domain: { name: string; version: string; chainId: number };
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}) => Promise<Hex>;

async function call(path: string, init?: RequestInit, timeoutMs = 20_000) {
  let res: Response;
  try {
    res = await fetch(`${textileApiUrl()}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new TextileError(`Textile request failed: ${(e as Error).message}`);
  }
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new TextileError(`Textile returned non-JSON (${res.status})`, res.status);
  }
  if (!res.ok) {
    const msg = json?.error?.message ?? json?.message ?? `HTTP ${res.status}`;
    throw new TextileError(`Textile error: ${msg}`, res.status, json);
  }
  return json.data;
}

const big = (v: unknown): bigint | undefined =>
  typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : undefined;

function tx(raw: any): TxData {
  return {
    to: getAddress(raw.to),
    data: raw.data,
    value: BigInt(raw.value ?? "0"),
    chainId: Number(raw.chainId),
  };
}

// Public, no key. A pair can appear with no levels (no liquidity), which
// is treated as max 0 so callers refuse it instead of crashing.
export async function getLevels(chainId = CELO_CHAIN_ID): Promise<PairLevels[]> {
  const data = await call(`/rfq/levels?chainId=${chainId}`);
  return (data.pairs as any[]).map((p) => ({
    sellToken: getAddress(p.sellToken),
    buyToken: getAddress(p.buyToken),
    sellDecimals: Number(p.sellDecimals),
    buyDecimals: Number(p.buyDecimals),
    minSell: big(p.minSellAmount) ?? 0n,
    maxSell: big(p.maxSellAmount) ?? 0n,
  }));
}

export function findPair(
  pairs: PairLevels[],
  sellToken: Address,
  buyToken: Address,
): PairLevels | undefined {
  return pairs.find(
    (p) =>
      p.sellToken.toLowerCase() === sellToken.toLowerCase() &&
      p.buyToken.toLowerCase() === buyToken.toLowerCase(),
  );
}

export type DepthCheck =
  | { ok: true }
  | { ok: false; reason: "no_pair" | "no_liquidity" | "below_min" | "above_max"; min?: bigint; max?: bigint };

// Cheap pre-check against published levels. The firm quote is still the
// authority: a size that passes here can come back no_quote.
export function checkDepth(pair: PairLevels | undefined, sellAmount: bigint): DepthCheck {
  if (!pair) return { ok: false, reason: "no_pair" };
  if (pair.maxSell === 0n) return { ok: false, reason: "no_liquidity" };
  if (sellAmount < pair.minSell) return { ok: false, reason: "below_min", min: pair.minSell, max: pair.maxSell };
  if (sellAmount > pair.maxSell) return { ok: false, reason: "above_max", min: pair.minSell, max: pair.maxSell };
  return { ok: true };
}

function body(req: QuoteRequest, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    chainId: CELO_CHAIN_ID,
    sellToken: req.sellToken,
    buyToken: req.buyToken,
    ...(req.sellAmount !== undefined
      ? { sellAmount: req.sellAmount.toString() }
      : { buyAmount: req.buyAmount.toString() }),
    ...extra,
  });
}

// Free, unsigned, indicative. No taker, no key.
export async function preview(req: QuoteRequest): Promise<Preview> {
  const d = await call("/rfq/preview", { method: "POST", body: body(req) });
  return {
    status: d.status,
    reason: d.reason,
    sellAmount: big(d.sellAmount),
    buyAmount: big(d.buyAmount),
    feeAmount: big(d.feeAmount),
    takerPays: big(d.takerPays),
    availableSellAmount: big(d.availableSellAmount),
  };
}

// Proof that we control the taker wallet. Needed on a firm request when
// calling without an API key. issuedAt is in milliseconds.
export async function signTakerControl(
  taker: Address,
  sign: SignTypedData,
  chainId = CELO_CHAIN_ID,
) {
  const nonce = toHex(randomBytes(32));
  const issuedAt = Date.now();
  const signature = await sign({
    domain: { name: "Textile Taker Control", version: "1", chainId },
    types: {
      TakerControl: [
        { name: "taker", type: "address" },
        { name: "chainId", type: "uint256" },
        { name: "nonce", type: "bytes32" },
        { name: "issuedAt", type: "uint256" },
      ],
    },
    primaryType: "TakerControl",
    message: { taker, chainId: BigInt(chainId), nonce, issuedAt: BigInt(issuedAt) },
  });
  return { nonce, issuedAt, signature };
}

// Firm quote. Blocks while makers answer, up to about 70 s worst case.
// The returned swap calldata must be sent exactly as given (plus our own
// attribution tag, added at execution time, not here).
export async function requestQuote(
  req: QuoteRequest,
  taker: Address,
  sign: SignTypedData,
): Promise<FirmResult> {
  const takerProof = await signTakerControl(taker, sign);
  const d = await call(
    "/rfq/request",
    { method: "POST", body: body(req, { taker, takerProof }) },
    75_000,
  );
  if (d.status !== "quoted") {
    return {
      status: "no_quote",
      reason: String(d.reason ?? d.status),
      retryAfterMs: typeof d.retryAfterMs === "number" ? d.retryAfterMs : undefined,
    };
  }
  const q = d.quote;
  const quote: FirmQuote = {
    rfqId: d.rfqId,
    claimToken: d.claimToken,
    sellAmount: BigInt(q.sellAmount),
    buyAmount: BigInt(q.buyAmount),
    feeAmount: BigInt(q.feeAmount),
    takerPays: BigInt(q.takerPays),
    rateRay: BigInt(q.rateRay),
    expiresAt: new Date(q.expiresAt),
    orderDeadline: new Date(q.orderDeadline),
    reactor: getAddress(q.reactor),
    taker: getAddress(q.taker),
    approval: tx(d.transactions.approval),
    swap: tx(d.transactions.swap),
  };
  // The quote is bound to one taker and one spend cap. Refuse anything else.
  if (quote.taker !== getAddress(taker)) throw new TextileError("Quote taker mismatch");
  if (req.sellAmount !== undefined && quote.takerPays > req.sellAmount)
    throw new TextileError("Quote takerPays exceeds requested sellAmount");
  if (req.buyAmount !== undefined && quote.buyAmount < req.buyAmount)
    throw new TextileError("Quote buyAmount is below the requested amount");
  if (quote.swap.value !== 0n) throw new TextileError("Unexpected non-zero swap value");
  return { status: "quoted", quote };
}

// Never send on a quote past its accept cutoff. Margin covers a slow approval.
export function isFresh(q: FirmQuote, marginMs = 5_000, now = Date.now()): boolean {
  return q.expiresAt.getTime() - now > marginMs;
}

export function ratePerUnit(buyAmount: bigint, buyDecimals: number, sellAmount: bigint, sellDecimals: number): string {
  // Human rate as a decimal string, 6 places, using bigint math only.
  const scale = 10n ** 6n;
  const num = buyAmount * 10n ** BigInt(sellDecimals) * scale;
  const den = sellAmount * 10n ** BigInt(buyDecimals);
  const r = num / den;
  return `${r / scale}.${(r % scale).toString().padStart(6, "0")}`;
}
