import { origin } from "./auth.js";

// ERC-8004 Identity Registry on Celo mainnet, from the Celo docs.
export const IDENTITY_REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as const;
export const AGENT_REGISTRY_ID = `eip155:42220:${IDENTITY_REGISTRY}`;
export const REPO_URL = "https://github.com/pope-h/celo-payout-agent";

export const IDENTITY_ABI = [
  { type: "function", name: "register", stateMutability: "nonpayable", inputs: [{ name: "agentURI", type: "string" }], outputs: [{ name: "agentId", type: "uint256" }] },
  { type: "function", name: "setAgentURI", stateMutability: "nonpayable", inputs: [{ name: "agentId", type: "uint256" }, { name: "newURI", type: "string" }], outputs: [] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "tokenURI", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "string" }] },
  { type: "event", name: "Registered", inputs: [{ name: "agentId", type: "uint256", indexed: true }, { name: "agentURI", type: "string", indexed: false }, { name: "owner", type: "address", indexed: true }] },
] as const;

// Same mark as the page header, so the agent looks the same in explorers.
const ICON =
  "data:image/svg+xml;base64," +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#454ADE"/><path d="M18 26h26l-7-7M46 38H20l7 7" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  ).toString("base64");

// The registration file the spec asks for. The public web address is only
// listed once one is configured, so a local run never advertises localhost.
export function registrationFile(agentId?: string) {
  const web = process.env.PUBLIC_ORIGIN ? origin() : undefined;
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: "Payout Agent",
    description:
      "Pays people in their own currency on Celo. The owner says who to pay and how much in NGN, BRL, ARS or IDR. " +
      "The agent prices each payout live on Textile FX, refuses what the market cannot fill, waits for passkey approval " +
      "inside a capped, expiring mandate, converts USDT, pays each wallet and writes a receipt with the captured rate. " +
      "Every transaction carries an ERC-8021 attribution tag.",
    image: ICON,
    services: [
      ...(web ? [{ name: "web", endpoint: web }, { name: "receipts", endpoint: `${web}/r/{jobId}` }] : []),
      { name: "source", endpoint: REPO_URL },
    ],
    x402Support: false,
    active: true,
    registrations: agentId ? [{ agentId: Number(agentId), agentRegistry: AGENT_REGISTRY_ID }] : [],
    supportedTrust: [],
  };
}

// The spec allows a base64 data URI, which keeps the whole file on chain
// and needs no host to stay up for the identity to resolve.
export const dataUri = (agentId?: string) =>
  `data:application/json;base64,${Buffer.from(JSON.stringify(registrationFile(agentId))).toString("base64")}`;
