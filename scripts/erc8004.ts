// Registers the agent on the ERC-8004 Identity Registry on Celo mainnet.
// The agent wallet sends it, so the agent wallet owns its identity. Without
// --send nothing is broadcast: it prints the file and simulates the call.
//
// Usage (PUBLIC_ORIGIN in .env adds the web address to the file):
//   node --env-file=.env --import tsx scripts/erc8004.ts register           simulate
//   node --env-file=.env --import tsx scripts/erc8004.ts register --send    broadcast
//   node --env-file=.env --import tsx scripts/erc8004.ts update <id> [--send]
//     rewrites the file with its own agentId, as the spec's registrations list asks
//   node --env-file=.env --import tsx scripts/erc8004.ts show <id>
import { encodeFunctionData, parseEventLogs } from "viem";
import { verifyTx } from "@celo/attribution-tags";
import { withTag } from "../src/attribution.js";
import { dataUri, IDENTITY_ABI, IDENTITY_REGISTRY, registrationFile } from "../src/erc8004.js";
import { clients } from "../src/execute.js";

const [cmd, arg] = process.argv.slice(2);
const send = process.argv.includes("--send");
const { account, pub, wallet } = clients();

if (cmd === "show") {
  const id = BigInt(arg ?? "");
  const [owner, uri] = await Promise.all([
    pub.readContract({ address: IDENTITY_REGISTRY, abi: IDENTITY_ABI, functionName: "ownerOf", args: [id] }),
    pub.readContract({ address: IDENTITY_REGISTRY, abi: IDENTITY_ABI, functionName: "tokenURI", args: [id] }),
  ]);
  console.log("owner", owner);
  console.log(uri.startsWith("data:") ? JSON.parse(Buffer.from(uri.split(",")[1]!, "base64").toString()) : uri);
  process.exit(0);
}

let data: `0x${string}`;
if (cmd === "register") {
  data = encodeFunctionData({ abi: IDENTITY_ABI, functionName: "register", args: [dataUri()] });
  console.log(JSON.stringify(registrationFile(), null, 2));
} else if (cmd === "update" && arg) {
  data = encodeFunctionData({ abi: IDENTITY_ABI, functionName: "setAgentURI", args: [BigInt(arg), dataUri(arg)] });
  console.log(JSON.stringify(registrationFile(arg), null, 2));
} else {
  console.log("Usage: erc8004.ts register|update <id>|show <id> [--send]");
  process.exit(1);
}

// Same ERC-8021 tag as every payout, so this transaction is attributed too.
const tx = { account, to: IDENTITY_REGISTRY, data: withTag(data) } as const;
const gas = await pub.estimateGas(tx);
console.log(`\nfrom ${account.address}\nsimulated ok, gas ${gas}`);
if (!send) {
  console.log("Dry run. Add --send to broadcast.");
  process.exit(0);
}

const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data });
console.log("sent", hash);
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success") throw new Error(`reverted: ${hash}`);
const reg = parseEventLogs({ abi: IDENTITY_ABI, eventName: "Registered", logs: receipt.logs });
if (reg[0]) console.log("agentId", reg[0].args.agentId.toString(), "owner", reg[0].args.owner);
const tag = await verifyTx({ client: pub, hash }).catch(() => null);
console.log("tag", tag?.codes ?? "not found");
console.log(`https://celoscan.io/tx/${hash}`);
