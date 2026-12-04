import { createPublicClient, http, pad, type Address } from "viem";
import { celo, celoSepolia } from "viem/chains";

// Self Agent ID registry: binds an agent key to a passport proof made on the
// owner's phone. Addresses from the Self docs and the agent SDK constants.
export const SELF = {
  mainnet: { chain: celo, registry: "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944", rpc: "https://forno.celo.org" },
  testnet: { chain: celoSepolia, registry: "0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379", rpc: "https://forno.celo-sepolia.celo-testnet.org" },
} as const;
export type SelfNetwork = keyof typeof SELF;

export const SELF_ABI = [
  { type: "function", name: "isVerifiedAgent", stateMutability: "view", inputs: [{ name: "agentPubKey", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "getAgentId", stateMutability: "view", inputs: [{ name: "agentPubKey", type: "bytes32" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "proofExpiresAt", stateMutability: "view", inputs: [{ name: "agentId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "agentNonces", stateMutability: "view", inputs: [{ name: "agent", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

export function selfClient(net: SelfNetwork) {
  return createPublicClient({ chain: SELF[net].chain, transport: http(SELF[net].rpc) });
}

// The registry keys an EVM agent by its address left padded to 32 bytes.
export const agentKeyOf = (a: Address) => pad(a, { size: 32 });

export interface SelfStatus {
  network: SelfNetwork;
  verified: boolean;
  agentId?: string;
  expiresAt?: string;
}

// "Verified" means a human proof exists and is still fresh. The registry
// answers that in one call; the id and expiry are for the page.
export async function selfStatus(net: SelfNetwork, agent: Address): Promise<SelfStatus> {
  const c = selfClient(net);
  const address = SELF[net].registry;
  const key = agentKeyOf(agent);
  const [verified, id] = await Promise.all([
    c.readContract({ address, abi: SELF_ABI, functionName: "isVerifiedAgent", args: [key] }),
    c.readContract({ address, abi: SELF_ABI, functionName: "getAgentId", args: [key] }),
  ]);
  if (id === 0n) return { network: net, verified: false };
  const exp = await c.readContract({ address, abi: SELF_ABI, functionName: "proofExpiresAt", args: [id] });
  return { network: net, verified, agentId: id.toString(), expiresAt: new Date(Number(exp) * 1000).toISOString() };
}
