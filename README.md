# Payout Agent

Pay people in their own currency on Celo. You say who to pay and how much in naira, reais, pesos or rupiah. The agent prices every payout live on Textile FX, refuses what the market cannot fill, waits for you to approve with a passkey, pulls up to that plan's cap from your Altana smart agentic wallet, converts USD₮ and pays each wallet. Then it writes a receipt that shows the rate it actually got.

Today, paying someone in Lagos or Jakarta from abroad means a bank wire or an exchange account on both ends, and days of waiting. Here the owner types one line and approves once; the recipient needs only a Celo wallet such as MiniPay, and is paid in their own currency in about a minute.

**Live:** https://payout.zplague.xyz (click *Try it as a guest* to price real payouts without signing in) · **A real receipt:** https://payout.zplague.xyz/r/b89496e0

Built for the Celo *Agents Open for Business* hackathon, entered in **Track 1: Stablecoin Corridors** (Textile FX) and **Track 4: Altana Smart Agentic Wallets**.

## What it does

```
"Ada 1,500 NGN"        plan             approve           fund               settle            receipt
 or a CSV file  ──▶  price each line ──▶ passkey signs ──▶ pull from the  ──▶ swap USD₮ on  ──▶ pull, rate,
 or contacts         on live depth,      plan + cap +      owner's Altana     Textile, pay      Celoscan links,
                     refuse the rest     expiry            wallet, capped     each wallet       ERC-8021 tag
                                                           per day on chain
```

1. **Describe.** Type one payout per line, upload a spreadsheet saved as CSV, or pick saved contacts. A contact is a name for a wallet, so "Ada 1,500 NGN" is enough.
2. **Plan.** Each line is checked: currency, address checksum, amount against the token's real decimals, and a live Textile preview against current depth. Lines that cannot be filled are refused with a plain reason before you see a total.
3. **Approve.** You set a spending cap and an expiry, then confirm with your passkey (Face ID, Touch ID or device PIN). The passkey signs a challenge bound to this plan, this cap and this expiry, so the approval cannot be reused for anything else.
4. **Fund.** The agent tops itself up from the owner's Altana wallet to what the plan may still spend, under a session key the chain limits to USD₮ transfers, a daily amount and an expiry. If the pull does not confirm, nothing is sent.
5. **Settle.** For each line the agent takes a firm Textile quote for the exact amount the recipient should get, checks it against the mandate, swaps and pays. Every transaction it sends carries our ERC-8021 tag.
6. **Receipt.** The receipt records the Altana pull, and for each line the quote id, captured rate, cost, fee and both transactions. Share a read-only link that shows only what is already public on chain: no names and no request text.

The owner can **discard** a draft, or **cancel** an approved plan at any point: every payout nothing has been sent for stops at once, and one already on chain finishes, so money is never left converted and unpaid.

## Corridors

USD₮ to cNGN (Nigeria), wBRL (Brazil), wARS (Argentina) and IDRX (Indonesia) on Celo mainnet, through Textile FX's RFQ marketplace. Decimals differ by token (6, 18 and 2) and are always read from the contract, never assumed. The page shows each corridor's live rate and depth.

## Hackathon requirements

| Requirement | Where |
|---|---|
| Celo mainnet, Textile FX conversion in a listed corridor | Proof swap [0xbd40e823…](https://celoscan.io/tx/0xbd40e823108fa8162d48c74e71f52c75a3d032a4785e10018341c295f532e192), plus the payout run below |
| Local stablecoin paid to a named user outside the team | **Henry** received 5,000 cNGN under our entry tag (and 10,000 earlier), funded from Altana, see below |
| ERC-8021 tag on every counted transaction | Code `celo_f773b40b8326`, the tag issued with our Loops House entry, from Dec 6. Earlier transactions, including those listed below, carry `celo_5f1040dc26ca` = `codeFromRepo("pope-h/celo-payout-agent")`, which we used before enrolling. The code is set in `.env` as `ATTRIBUTION_CODE` and appended by [`src/attribution.ts`](src/attribution.ts) to every transaction the agent's key sends: swaps, payments, the ERC-8004 registration and, from Dec 6, token approvals (earlier approvals were untagged). After each Altana pull, swap and payment, `verifyTx` reads the tag back from the chain and the receipt shows it; it records the result and does not block a payment. Approvals are tagged but not read back. Altana pulls are sent by Altana's relay, which adds `altana` beside our code |
| ERC-8004 identity | Agent **10255** on the Identity Registry `0x8004A169…a432`, owned by the agent wallet. [Register](https://celoscan.io/tx/0x50c63be06a45a17b9eb50d43690ca3ca061f70eda5c1e63ea27508264a915824), [update](https://celoscan.io/tx/0xceb228e7bdb438a219978824cffb7d4509f6c5f02cf5c5caec35e3523a427cf3). Registration file also served at [/.well-known/agent-registration.json](https://payout.zplague.xyz/.well-known/agent-registration.json) |
| Altana smart agentic wallet (Track 4) | The treasury sits in the owner's Altana wallet; the agent's key holds a session limited to USD₮ transfers, 20 USD₮ a day, expiring Dec 12. [Grant](https://celoscan.io/tx/0x71b711a3773dafc38560b958bbc3d633507ce67967cd0d25e2cb7942f6daf1ad), see below |
| Self Agent ID (recommended) | Registered and verified on Celo Sepolia, see below |
| Public repo, no keys | This repository. Keys live only in `.env`, which is ignored |

### Every corridor, on chain

Conversions sent by the agent through Textile FX on Celo mainnet. All but the wBRL row carry our entry tag `celo_f773b40b8326`.

| Corridor | Conversion | Payment | Receipt |
|---|---|---|---|
| USD₮ to cNGN, 5,000 to Henry | [0x648f9795…](https://celoscan.io/tx/0x648f97958d60d86a39bb218e3ee08d910a26836d52ed93192cdc7f26b070260c) | [0x15de6a47…](https://celoscan.io/tx/0x15de6a4794d4091023e08c8f00434eff2de5e795adc341528f4795905023af98) | [b89496e0](https://payout.zplague.xyz/r/b89496e0) |
| USD₮ to IDRX, 20,000 | [0x42f435a0…](https://celoscan.io/tx/0x42f435a0bb50544ec2851c33d82d7c4630fd4b9de56092c6af754dd2f83957fc) | [0x577331fc…](https://celoscan.io/tx/0x577331fc347c4aea6debba45927caf26b6104286de83572c6b8bddaf92808f9a) | [0991d15b](https://payout.zplague.xyz/r/0991d15b) (one plan, two lines) |
| USD₮ to cNGN, 1,500 | [0x8d046fb9…](https://celoscan.io/tx/0x8d046fb9ae4d226006d9e6b3a91fce228590d98b4615d28b5d7e0bf3b2c8cdb1) | [0x5f3a0263…](https://celoscan.io/tx/0x5f3a026333022afb47fb76fe3d3b19ac515e762966389b1896f6bbcce896a232) | [0991d15b](https://payout.zplague.xyz/r/0991d15b) |
| USD₮ to wBRL, 6 (earlier tag) | [0x8dbea954…](https://celoscan.io/tx/0x8dbea9546cd87eaab4ecad5bba11f349be38b49c6df9f731f49644e4fec9bd23) | [0x5cbf8824…](https://celoscan.io/tx/0x5cbf8824fe7b9aadb0dee750e8be1bc428b0f6c2ad35ab2b85c27bdd546f1b9e) | [0809d1ed](https://payout.zplague.xyz/r/0809d1ed) |
| USD₮ to wARS, 2,000 to Henry | [0x12d6816f…](https://celoscan.io/tx/0x12d6816fd3eb2973da5826bffe1b07da4b92e7019c737d6f358f6705d0437ae9) | [0x7c93454b…](https://celoscan.io/tx/0x7c93454b26c64bafe3356345615d263d4db7be55c5c54b936a6ecf37e4cf666a) | [ad28a274](https://payout.zplague.xyz/r/ad28a274) |

### A named user: Henry

Henry, who is not on the team, is paid in cNGN to his own wallet `0xe481…B9C5`. The owner approves with a passkey, and the agent does the rest in three transactions. The tags below are what `verifyTx` reads back from the chain for each one.

**Dec 6, 5,000 cNGN, under our entry's tag.** Job `b89496e0`, [public receipt](https://payout.zplague.xyz/r/b89496e0).

| Step | Transaction | Tags found |
|---|---|---|
| Fund: 3.440016 USD₮ pulled from the owner's Altana wallet | [0x886b57bb…](https://celoscan.io/tx/0x886b57bb2092c626b059d9b7abe99b29d18860fe17775a303808c7922523b7e1) | `altana`, `celo_f773b40b8326` |
| Swap: 3.42686 USD₮ to 5,000 cNGN at 1,459.0616 per USD₮, fee 0.000685 USD₮ | [0x648f9795…](https://celoscan.io/tx/0x648f97958d60d86a39bb218e3ee08d910a26836d52ed93192cdc7f26b070260c) | `celo_f773b40b8326` |
| Pay: 5,000 cNGN to Henry | [0x15de6a47…](https://celoscan.io/tx/0x15de6a4794d4091023e08c8f00434eff2de5e795adc341528f4795905023af98) | `celo_f773b40b8326` |

**Dec 6, 10,000 cNGN, before enrolling** (earlier tag). Job `a5156c33`, [public receipt](https://payout.zplague.xyz/r/a5156c33).

| Step | Transaction | Tags found |
|---|---|---|
| Fund: 6.895185 USD₮ pulled from the owner's Altana wallet | [0xaf46509f…](https://celoscan.io/tx/0xaf46509f65bccbad223b814a2e7ce54023b0c0f7793fdf123a2ffb34e3bdee53) | `altana`, `celo_5f1040dc26ca` |
| Swap: 6.860771 USD₮ to 10,000 cNGN at 1,457.5621 per USD₮, fee 0.001371 USD₮ | [0xee1b742e…](https://celoscan.io/tx/0xee1b742e3db6e65da8ca0a632fba58f30abc8cb2c725899be5475eb574d4cd38) | `celo_5f1040dc26ca` |
| Pay: 10,000 cNGN to Henry | [0x2101d1ec…](https://celoscan.io/tx/0x2101d1ece8b9e1317ca6fbba813bf7d51a933ca7e48052353849662e9e7ca039) | `celo_5f1040dc26ca` |

### The first real payout run

Job `0809d1ed`: 1,500 cNGN and 6 wBRL to two wallets, 2.091508 USD₮ spent, every transaction tagged.

| Line | Conversion | Payment |
|---|---|---|
| 1,500 cNGN at 1,446.5667 per USD₮ | [0xd6da9a27…](https://celoscan.io/tx/0xd6da9a27ee287bfe6cb362945628b41bccaa8f16bf2ac9863d4e43a0a8458d40) | [0xec8a27be…](https://celoscan.io/tx/0xec8a27bead05eda56756c86b8212f613891056b356b68a38ffbf8a47d5f97804) |
| 6 wBRL at 5.6895 per USD₮ | [0x8dbea954…](https://celoscan.io/tx/0x8dbea9546cd87eaab4ecad5bba11f349be38b49c6df9f731f49644e4fec9bd23) | [0x5cbf8824…](https://celoscan.io/tx/0x5cbf8824fe7b9aadb0dee750e8be1bc428b0f6c2ad35ab2b85c27bdd546f1b9e) |

Running the same job again sent nothing: each line is swapped once and paid once.

### Altana smart agentic wallet

The agent should never hold more than one plan's worth of money, and a stolen server should never be able to empty the treasury. Altana makes that an on-chain guarantee instead of a promise in our code.

- **The treasury is the owner's.** It lives in the owner's Altana wallet `0x99AE…B660`. The agent's own key, `0x376D…84FD`, holds a session on it that the Altana account contract enforces: it may call `transfer` on USD₮ and nothing else, up to **20 USD₮ a day**, until **Dec 12**. The owner revokes it in one transaction; expiry needs none. [Grant tx](https://celoscan.io/tx/0x71b711a3773dafc38560b958bbc3d633507ce67967cd0d25e2cb7942f6daf1ad).
- **The agent pulls per plan.** Before quoting, it tops itself up to the plan's remaining cap and confirms the amount from the chain's `Transfer` logs, not the relay's word. The page shows the Altana balance and today's limit left. Approval is refused before the passkey prompt when the wallet or today's limit cannot cover the plan.
- **The admin key never touches the server.** The owner grants and revokes from their own machine with [`scripts/altana.ts`](scripts/altana.ts). The server keeps only the session's public half, re-attached to the agent's key at load. The session key is the agent's existing key, so no new key is ever generated.
- **Why Textile swaps stay on the agent's key.** Textile checks a quote's taker signature on its own servers. A smart wallet signs through ERC-1271, which Altana allows only for contracts approved in advance, so the swap runs from the agent's wallet after the pull. That keeps the Track 1 flow exactly as proven.
- **Setup notes.** Altana upgrades the admin account in place with one authorization signed for every chain at nonce 0, so the admin must be a fresh account; the script refuses a used one with a clear message. Registering the session key on Celo cost about 22 CELO, once. Each pull costs about 0.009 USD₮ in relay fees.

### Self Agent ID

Self Agent ID ties an agent's key to a passport proof made on the owner's phone, so anyone can check that a real, unique person stands behind the agent. Here it is bound to the **wallet that actually pays**, not a fresh key:

- The SDK quickstart creates a new key on Self's server, so we do not use it. [`scripts/self-register.ts`](scripts/self-register.ts) uses the SDK's lower level pieces instead: it signs the registry challenge locally with the agent's key and hands Self only the address and a signature. The key never leaves the machine.
- **Verified on Celo Sepolia** with a Self test passport: agent #117, [registration tx](https://celo-sepolia.blockscout.com/tx/0x35308ec3d4ec124ce2ab0a53ada68db2e6b9cc697b6ae7a262cd983790fc064b). The identity NFT is owned by `0x376D…84FD`, the paying wallet.
- **Mainnet is blocked for now:** the Self app does not support Nigerian passports yet and shows "Coming Soon". When it does, `self-register.ts mainnet` and one scan finish the job.
- The page reads both registries live. The treasury card shows the Sepolia test badge today and switches to a "Human-backed" badge by itself once a mainnet proof exists.

## Why it is safe to let it move money

- **A mandate, not a blank cheque.** Approval fixes a plan hash over the recipients, tokens and amounts, plus a spending cap and an expiry. Before every swap the agent checks that the plan was not changed, the recipient and token are in the mandate, the quote delivers at least the planned amount, the spend stays under the cap, and the mandate has not expired.
- **The owner's passkey signs the decision.** The approval challenge is single use, expires in three minutes and carries the job, cap and expiry. The server uses those signed values, not whatever the browser sends next.
- **Spend is reserved before broadcast.** If a swap reverts, the reservation is released and nothing else changes.
- **Nothing ambiguous is retried blindly.** Each line moves through `planned → submitting_swap → swapped → submitting_transfer → paid`. A send whose outcome is unknown becomes `needs_review` and waits for a human.
- **Amounts come from the chain.** Received amounts are read from `Transfer` logs in the receipt, not from a balance read that a public RPC may serve stale.
- **The treasury is capped on chain.** The agent holds only a float; the rest sits in the owner's Altana wallet behind a session that allows USD₮ transfers only, up to a daily limit, until an expiry.
- **The owner can stop it.** Discard a draft, or cancel an approved plan: the run checks for a cancel before every line and again just before broadcasting a swap.
- **Quotes are checked, not trusted.** The agent rejects a quote made out to another taker, one that would charge more than its sell amount, deliver less than requested or carry a non-zero value, and never sends one that is about to expire.

## Made for people who do not live in crypto

- **Passkey sign in.** No password, no wallet extension, no seed phrase. A setup code from the server's environment enrols the first passkey and can replace a lost one.
- **Contacts and CSV.** Pay by name. Upload the spreadsheet you already have; columns can be in any order, and bad rows are skipped with a reason.
- **Plain language.** Refusals say what happened and what to do ("No maker can fill this size right now… Try a smaller amount"), not error codes.
- **Shareable receipts.** A read-only link for the recipient, the accountant or a judge.
- **Guest mode.** Anyone can try the real pricing path without signing in: type payouts or upload a CSV and see live Textile prices, depth checks and refusals. Only the owner can approve; guest plans are never saved, never see the owner's contacts, and are rate limited. Guests also see the recent payouts that reached the chain, without names, each linking to its public receipt.

## Run it

Node 20 or newer.

```sh
npm install
cp .env.example .env     # AGENT_PRIVATE_KEY, ATTRIBUTION_CODE, OWNER_TOKEN (openssl rand -hex 24)
npm test                 # 50 tests, no network
npm run build && npm start
```

Open **http://localhost:8787** (passkeys do not accept `127.0.0.1`), enter `OWNER_TOKEN` as the setup code and save a passkey.

**Reproduce a real payout on Celo mainnet:**

1. Fund the agent's address with about 0.5 CELO for gas (each payout costs a few thousandths of a CELO), and either a little USD₮ as its float or an Altana allowance (see below).
2. Type `Pay 0x<recipient> 1500 NGN`, then **Price payouts**. Textile's minimum is about 1 USD₮ per line.
3. **Approve and pay**, and confirm with the passkey. The run pulls from Altana if set up, swaps and pays, in about a minute.
4. Open the receipt: rate, fee, Celoscan links and the tag `verifyTx` found on each transaction. **Share** gives the public link.

Also useful:

```sh
npm run preview -- cNGN 1                                          # unsigned depth check and quote, no key needed
node --env-file=.env --import tsx scripts/check-wallet.ts          # address and balances, never the key
npm run agent -- plan "Ada 0x... 1500 NGN"                         # the same agent from the command line
node --env-file=.env --import tsx scripts/erc8004.ts register      # simulates, add --send to broadcast
node --env-file=.env --import tsx scripts/self-register.ts testnet # Self Agent ID QR flow
```

The Altana allowance is optional; without it the agent spends what its own wallet holds. To set it up, put the owner's own fresh key in `ALTANA_ADMIN_KEY` on the owner's machine (never on the server), then:

```sh
node --env-file=.env --import tsx scripts/altana.ts wallet                          # address and balances to fund
node --env-file=.env --import tsx scripts/altana.ts grant --limit 20 --days 7       # simulates, add --send
node --env-file=.env --import tsx scripts/altana.ts revoke                          # simulates, add --send
```

`grant` saves `data/altana-session.json`, which holds no key; copy it to the server's data volume.

Deployment notes for a small shared server are in [`deploy/lighthouse/README.md`](deploy/lighthouse/README.md): one container, 256 MB cap, about 70 to 95 MB in use. The Altana SDK loads only when funds are pulled.

## How the code is laid out

| File | Role |
|---|---|
| `src/textile.ts` | Textile FX v2: levels, unsigned preview, firm quote with an EIP-712 taker proof |
| `src/plan.ts`, `src/csv.ts`, `src/contacts.ts` | Read text, CSV and contacts; validate and price every line |
| `src/mandate.ts` | Plan hash, cap, expiry and the single check before any swap |
| `src/agent.ts` | The run: resumable, idempotent, holds anything ambiguous for review |
| `src/execute.ts` | The only code that signs or sends |
| `src/attribution.ts` | ERC-8021 suffix on every transaction |
| `src/auth.ts` | Passkeys, single use challenges, sessions |
| `src/server.ts`, `public/index.html` | API and the owner page, no framework |
| `src/altana.ts`, `scripts/altana.ts` | The Altana allowance: the agent's pull, and the owner's grant and revoke |
| `src/self.ts`, `src/erc8004.ts` | Identity: Self registry reads, ERC-8004 registration file |

## Honest limits

- **Recipients need a Celo wallet.** Paying someone who only has a bank account needs an off-ramp, which is the natural next step.
- **Depth moves.** Textile has no partial fills: if no maker covers a size, there is no quote. wBRL depth has swung from about $1,400 to under $10 during the event. The agent refuses such lines instead of guessing.
- **One owner per deployment.** Each deployment has one wallet and one owner. That is deliberate, since the mandate only ever governs that owner's money.
- **Fee.** Textile states a 1 bp taker fee. We measured about 2 bp (0.0002 USD₮ per 1 USD₮), and receipts show the actual fee per line.
- **Altana pulls are submitted by Altana's relay.** The relay sends the transaction and pays its gas, so the pull carries Altana's tag alongside ours (`altana`, `celo_f773b40b8326`, as `verifyTx` reports for Henry's run). The swaps and payments are sent by the agent's own key and carry only ours.
- **The pull is sized to the cap, not the exact cost.** The agent tops itself up to the plan's remaining cap, which includes the price buffer shown at approval. Whatever a run does not spend stays in the agent's float and is used first by the next plan.
- **Makers may deliver a little more than asked.** The recipient always gets exactly the planned amount. Any extra from the swap stays in the agent's float, and the receipt says so.
- **The Altana session is live during judging.** It allows USD₮ transfers only, 20 a day, and expires on Dec 12. The owner will revoke it after judging, in one transaction with `scripts/altana.ts revoke --send`.
- `npm audit` flags issues in dev-only packages (the test runner, and `ws` through `ethers` in the Self SDK). None of them ship in the server image. The Self SDK is BUSL-1.1 licensed and used only by the registration script.

## Provenance

Every line in this repository was written during the hackathon. It is a standalone agent with no code from other projects. It is designed so a payroll or treasury platform can call it as its cross-border payout rail, with the platform supplying the user directory and the agent supplying pricing, mandate checks, settlement and receipts.
