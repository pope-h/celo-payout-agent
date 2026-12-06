import type { Address, Hex } from "viem";
import type { FirmQuote, FirmResult, QuoteRequest } from "./textile.js";

export type LineStatus =
  | "planned"
  | "refused" // never sent: unsupported, no depth, bad address
  | "failed" // nothing left the wallet except gas, safe to retry
  | "submitting_swap" // broadcast may have happened, see swapHash
  | "swapped" // USDT converted, transfer still to do
  | "submitting_transfer"
  | "paid"
  | "needs_review" // ambiguous, a human checks the chain before any retry
  | "cancelled"; // the owner stopped it before anything was sent for it

export interface Line {
  index: number;
  label?: string;
  recipient: Address;
  symbol: string;
  token: Address;
  decimals: number;
  amountOut: bigint; // exact amount the recipient gets, in token base units
  estUsdt?: bigint; // preview cost in USDT base units
  status: LineStatus;
  refusal?: string;
  error?: string;
  attempts: number;
  // Captured when the firm quote is accepted, printed on the receipt.
  rate?: string; // local units per 1 USDT
  quoteId?: string;
  takerPays?: bigint;
  feeAmount?: bigint;
  buyAmount?: bigint;
  quoteExpiresAt?: string;
  approvalHash?: Hex;
  swapHash?: Hex;
  revertedSwapHash?: Hex;
  received?: bigint;
  transferHash?: Hex;
  swapTag?: string[] | null;
  transferTag?: string[] | null;
  paidAt?: string;
}

export interface Mandate {
  capUsdt: bigint; // total the agent may spend, USDT base units
  spentUsdt: bigint; // reserved or spent so far
  recipients: Address[];
  symbols: string[];
  expiresAt: string;
  planHash: Hex;
  approvedAt: string;
  approvedBy: string;
}

// USDT pulled from the owner's Altana wallet into the agent before a run.
export interface Funding {
  hash: Hex;
  amount: bigint;
  from: Address;
  tag?: string[] | null;
  at: string;
}

export interface Job {
  id: string;
  text: string;
  createdAt: string;
  usdtDecimals: number;
  slippageBps: number;
  lines: Line[];
  mandate?: Mandate;
  funding?: Funding[];
  cancelledAt?: string;
}

// Everything that touches the chain or Textile. Faked in tests.
export interface Rails {
  quote(req: QuoteRequest): Promise<FirmResult>;
  ensureAllowance(quote: FirmQuote): Promise<Hex | undefined>;
  sendSwap(quote: FirmQuote): Promise<Hex>;
  confirmSwap(hash: Hex, buyToken: Address): Promise<{ ok: boolean; received: bigint }>;
  sendTransfer(token: Address, to: Address, amount: bigint): Promise<Hex>;
  confirmTransfer(hash: Hex, token: Address, to: Address, amount: bigint): Promise<boolean>;
  tagOf(hash: Hex): Promise<string[] | null>;
  // Tops the agent up to the given USDT from the owner's Altana wallet.
  // Absent, or resolving to nothing, means the agent spends what it holds.
  fund?(needed: bigint): Promise<{ hash: Hex; amount: bigint; from: Address } | undefined>;
  now(): number;
}
