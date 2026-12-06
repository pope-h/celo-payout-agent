import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { verifyTx } from "@celo/attribution-tags";
import { topUp } from "./altana.js";
import { withTag } from "./attribution.js";
import { agentKey, celoRpcUrl } from "./config.js";
import { requestQuote } from "./textile.js";
import type { Rails } from "./types.js";

export function clients() {
  const account = privateKeyToAccount(agentKey());
  const transport = http(celoRpcUrl());
  return {
    account,
    pub: createPublicClient({ chain: celo, transport }),
    wallet: createWalletClient({ account, chain: celo, transport }),
  };
}

// The only code that signs or sends. Textile's calldata goes out as
// returned, plus our attribution tag. Transfers carry the tag too.
export function liveRails(): Rails {
  const { account, pub, wallet } = clients();
  const me = account.address;

  // Amounts come from logs in the receipt, not from a balance read, because
  // a public RPC can serve a balance from before the block.
  const transfersTo = (logs: readonly any[], token: Address, to: Address) =>
    parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: logs as any })
      .filter((l) => l.address.toLowerCase() === token.toLowerCase() && l.args.to.toLowerCase() === to.toLowerCase());

  return {
    quote: (req) => requestQuote(req, me, (a) => account.signTypedData(a as any)),

    async ensureAllowance(quote) {
      const sell = quote.approval.to; // Textile's approval is on the sell token
      const allowance = await pub.readContract({ address: sell, abi: erc20Abi, functionName: "allowance", args: [me, quote.reactor] });
      if (allowance >= quote.takerPays) return undefined;
      // Approvals carry the tag too: every transaction the agent sends counts.
      if (allowance > 0n) {
        // USDT-style tokens reject nonzero to nonzero approvals.
        const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [quote.reactor, 0n] });
        const reset = await wallet.sendTransaction({ to: sell, data: withTag(data), value: 0n });
        await pub.waitForTransactionReceipt({ hash: reset });
      }
      const hash = await wallet.sendTransaction({ to: quote.approval.to, data: withTag(quote.approval.data), value: 0n });
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error("approval reverted");
      return hash;
    },

    sendSwap: (quote) =>
      wallet.sendTransaction({ to: quote.swap.to, data: withTag(quote.swap.data), value: 0n }),

    async confirmSwap(hash, buyToken) {
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== "success") return { ok: false, received: 0n };
      const received = transfersTo(r.logs, buyToken, me).reduce((a, l) => a + l.args.value, 0n);
      return { ok: true, received };
    },

    sendTransfer(token, to, amount) {
      const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [getAddress(to), amount] });
      return wallet.sendTransaction({ to: token, data: withTag(data), value: 0n });
    },

    async confirmTransfer(hash, token, to, amount) {
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== "success") return false;
      return transfersTo(r.logs, token, to).some((l) => l.args.value === amount);
    },

    // A public RPC can return the receipt before every node serves the
    // transaction itself, so a lookup right after mining may miss the tag.
    // Seen live on a payment that was tagged on chain. Ask a few times.
    async tagOf(hash) {
      for (let i = 0; ; i++) {
        try {
          const t = await verifyTx({ client: pub, hash });
          if (t?.codes?.length) return t.codes;
        } catch {}
        if (i === 3) return null;
        await new Promise((r) => setTimeout(r, 2_000));
      }
    },

    fund: (needed) => topUp(pub, needed),

    now: () => Date.now(),
  };
}

export type { Hex };
