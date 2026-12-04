// Registers the agent's own wallet with Self Agent ID.
//
// The SDK quickstart creates a fresh key on Self's server. We do not want
// that: the identity must sit on the wallet that actually pays, and that key
// never leaves this machine. So we use the SDK's lower level pieces, the same
// ones its CLI uses: sign the registry challenge locally, pack the agent
// address and signature into the proof's user data, and hand that to Self's
// QR page. Only the address and a signature leave the machine.
//
// Usage:
//   node --env-file=.env --import tsx scripts/self-register.ts testnet
//   node --env-file=.env --import tsx scripts/self-register.ts mainnet
//   add "status" to only print the current state
import { buildWalletFreeRegisterUserDataAscii, signRegistrationChallenge } from "@selfxyz/agent-sdk";
import { privateKeyToAccount } from "viem/accounts";
import { agentKey } from "../src/config.js";
import { SELF, SELF_ABI, selfClient, selfStatus, type SelfNetwork } from "../src/self.js";

const net = process.argv[2] as SelfNetwork;
if (net !== "testnet" && net !== "mainnet") {
  console.log("Usage: self-register.ts testnet|mainnet [status]");
  process.exit(1);
}
const agent = privateKeyToAccount(agentKey()).address;
const { registry, chain } = SELF[net];

const before = await selfStatus(net, agent);
console.log(`agent ${agent} on ${chain.name}`);
console.log("status", before);
if (process.argv[3] === "status") process.exit(0);
if (before.verified) {
  console.log("Already verified, nothing to do.");
  process.exit(0);
}

// The challenge includes the registry's nonce for this agent, so read it
// rather than assume a first registration.
const nonce = await selfClient(net).readContract({ address: registry, abi: SELF_ABI, functionName: "agentNonces", args: [agent] });

// Wallet free mode: the agent address owns its identity NFT, so the human
// identifier in the challenge is the agent itself. No extra disclosures: the
// only claim we need is that a unique real person stands behind the agent.
const disclosures = { minimumAge: 0 as const, ofac: false };
const signed = await signRegistrationChallenge(agentKey(), {
  humanIdentifier: agent,
  chainId: chain.id,
  registryAddress: registry,
  nonce,
});
if (signed.agentAddress.toLowerCase() !== agent.toLowerCase()) throw new Error("Signer does not match the agent address");
const userDefinedData = buildWalletFreeRegisterUserDataAscii({
  agentAddress: agent,
  signature: { r: signed.r, s: signed.s, v: signed.v },
  disclosures,
});

// Same payload shape the SDK CLI sends to Self's hosted QR page.
const payload = {
  version: 1,
  operation: "register",
  mode: "wallet-free",
  chainId: chain.id,
  registryAddress: registry,
  endpointType: net === "mainnet" ? "celo" : "staging_celo",
  // Self's page only accepts its own app name and scope.
  appName: "Self Agent ID",
  scope: "self-agent-id",
  humanIdentifier: agent,
  disclosures: { ...disclosures, nationality: false, name: false, date_of_birth: false, gender: false, issuing_state: false },
  userDefinedData,
  expiresAt: Date.now() + 30 * 60_000,
};
const url = `https://agent-api.self.xyz/cli/register?payload=${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
console.log("\nOpen this on your computer and scan the QR with the Self app:\n");
console.log(url);
console.log("\nWaiting for the proof to land on chain (up to 30 minutes)...");

const end = Date.now() + 30 * 60_000;
while (Date.now() < end) {
  await new Promise((r) => setTimeout(r, 5_000));
  const s = await selfStatus(net, agent).catch(() => undefined);
  if (s?.verified) {
    console.log("verified", s);
    process.exit(0);
  }
}
console.log("Timed out. Run it again to get a fresh link.");
process.exit(2);
