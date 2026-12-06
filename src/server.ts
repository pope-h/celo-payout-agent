import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { createPublicClient, erc20Abi, formatUnits, http, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { cancelLines, requestCancel, runJob } from "./agent.js";
import { allowance } from "./altana.js";
import {
  assertionOptions,
  AuthError,
  endSession,
  newSession,
  origin,
  passkeyCount,
  registrationOptions,
  SESSION_COOKIE,
  sessionCookie,
  validSession,
  verifyAssertion,
  verifyRegistration,
} from "./auth.js";
import { agentKey, celoRpcUrl } from "./config.js";
import { addContact, listContacts, removeContact } from "./contacts.js";
import { csvToText } from "./csv.js";
import { registrationFile } from "./erc8004.js";
import { liveRails } from "./execute.js";
import { approve } from "./mandate.js";
import { buildJob, defaultCap, estimatedTotal, parseIntent } from "./plan.js";
import { onChain, renderReceipt, toPublic } from "./receipt.js";
import { selfStatus, type SelfStatus } from "./self.js";
import { listJobs, loadJob, saveJob } from "./store.js";
import { findPair, getLevels, preview, ratePerUnit } from "./textile.js";
import { TOKENS, readDecimals } from "./tokens.js";
import type { Job } from "./types.js";

// These endpoints can spend the agent's funds. The owner signs in with a
// passkey; OWNER_TOKEN is the setup code that enrols the first passkey and
// still works as a bearer token for scripts on the server itself.
const TOKEN = process.env.OWNER_TOKEN ?? "";
if (TOKEN.length < 24) throw new Error("OWNER_TOKEN must be set in .env (24+ chars)");
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
const MAX_LINES = 50;

const pub = createPublicClient({ chain: celo, transport: http(celoRpcUrl()) });
const agentAddress = privateKeyToAccount(agentKey()).address;
// Resolved from the working directory so the same path works from src and dist.
const page = readFileSync(resolve("public/index.html"));

// Progress messages for the status feed. In memory only: the job file is
// the record, this is just what the page shows while a run is live.
const feeds = new Map<string, { t: string; msg: string }[]>();
const active = new Set<string>();

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

function hasSetupCode(req: IncomingMessage): boolean {
  const got = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
}

const signedIn = (req: IncomingMessage) => validSession(cookie(req, SESSION_COOKIE));
const authed = (req: IncomingMessage) => hasSetupCode(req) || signedIn(req);

function send(res: ServerResponse, status: number, body: unknown, type = "application/json", extra: Record<string, string> = {}) {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    ...extra,
  });
  res.end(type.startsWith("application/json") ? JSON.stringify(body) : (body as string | Buffer));
}

async function readBody(req: IncomingMessage): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 65_536) throw new HttpError(413, "Request too large");
    chunks.push(c as Buffer);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
  } catch {
    throw new HttpError(400, "Body is not JSON");
  }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// Human units for the page. Raw bigint never reaches the browser.
// The public version is for a shared receipt link: no request text, no
// names, no internal errors, and only lines that reached the chain.
function view(full: Job, publicView = false) {
  const job = publicView ? toPublic(full) : full;
  const d = job.usdtDecimals;
  const usdt = (v?: bigint) => (v === undefined ? undefined : formatUnits(v, d));
  const m = job.mandate;
  return {
    id: job.id,
    text: job.text,
    createdAt: job.createdAt,
    cancelledAt: job.cancelledAt,
    estimatedTotal: usdt(estimatedTotal(job)),
    defaultCap: usdt(defaultCap(job)),
    running: active.has(job.id),
    mandate: m && {
      cap: usdt(m.capUsdt),
      spent: usdt(m.spentUsdt),
      expiresAt: m.expiresAt,
      approvedAt: m.approvedAt,
      approvedBy: m.approvedBy,
      planHash: m.planHash,
    },
    lines: job.lines.map((l) => ({
      index: l.index,
      label: l.label,
      recipient: l.recipient,
      symbol: l.symbol,
      amount: l.decimals ? formatUnits(l.amountOut, l.decimals) : undefined,
      estUsdt: usdt(l.estUsdt),
      status: l.status,
      refusal: l.refusal,
      error: l.error,
      rate: l.rate,
      cost: usdt(l.takerPays),
      fee: usdt(l.feeAmount),
      swapHash: l.swapHash,
      transferHash: l.transferHash,
      swapTag: l.swapTag,
      transferTag: l.transferTag,
      paidAt: l.paidAt,
    })),
    funding: (job.funding ?? []).map((f) => ({ hash: f.hash, amount: usdt(f.amount), from: f.from, at: f.at })),
    feed: publicView ? [] : (feeds.get(job.id) ?? []),
    receipt: renderReceipt(full, { publicView }),
    public: publicView,
    unsent: full.lines.length - job.lines.length,
  };
}

// Live rate and depth per corridor for the page. Cached so an open tab
// cannot turn into a stream of calls to Textile.
const CORRIDORS = [
  { code: "NGN", symbol: "cNGN", name: "Nigerian naira" },
  { code: "BRL", symbol: "wBRL", name: "Brazilian real" },
  { code: "ARS", symbol: "wARS", name: "Argentine peso" },
  { code: "IDR", symbol: "IDRX", name: "Indonesian rupiah" },
] as const;
let corridorCache: { at: number; body: unknown } | undefined;

async function corridors() {
  if (corridorCache && Date.now() - corridorCache.at < 30_000) return corridorCache.body;
  let levels;
  try {
    levels = await getLevels();
  } catch (e) {
    // Textile slow or down: show the last good numbers, marked as stale.
    if (corridorCache) return { ...(corridorCache.body as object), stale: true };
    throw e;
  }
  const usdtDec = await readDecimals(pub, TOKENS.USDT);
  const one = parseUnits("1", usdtDec);
  const rows = await Promise.all(
    CORRIDORS.map(async (c) => {
      const token = TOKENS[c.symbol];
      const pair = findPair(levels, TOKENS.USDT, token);
      try {
        if (!pair || pair.maxSell === 0n) throw new Error("no liquidity");
        const [dec, p] = await Promise.all([
          readDecimals(pub, token),
          preview({ sellToken: TOKENS.USDT, buyToken: token, sellAmount: one }),
        ]);
        if (p.status !== "preview" || !p.buyAmount) throw new Error("no quote");
        return { ...c, live: true, rate: ratePerUnit(p.buyAmount, dec, one, usdtDec), maxUsdt: formatUnits(pair.maxSell, usdtDec) };
      } catch {
        return { ...c, live: false };
      }
    }),
  );
  const body = { asOf: new Date().toISOString(), corridors: rows };
  corridorCache = { at: Date.now(), body };
  return body;
}

// Self Agent ID: is a verified human behind this agent? Read from the
// registry on both networks, cached because proofs change rarely.
let selfCache: { at: number; body: Record<string, SelfStatus | null> } | undefined;
async function selfInfo() {
  if (selfCache && Date.now() - selfCache.at < 5 * 60_000) return selfCache.body;
  const [mainnet, testnet] = await Promise.all(
    (["mainnet", "testnet"] as const).map((n) => selfStatus(n, agentAddress).catch(() => null)),
  );
  selfCache = { at: Date.now(), body: { mainnet: mainnet ?? null, testnet: testnet ?? null } };
  return selfCache.body;
}

// How much the owner's Altana wallet can still fund: what it holds, and
// what is left of today's limit. Pulls are counted from our own job records
// (UTC day, as the chain counts), with a margin for relay fees, which also
// come out of the limit. The chain enforces the real limit either way.
async function altanaHeadroom() {
  const a = allowance();
  if (!a) return undefined;
  const dec = await readDecimals(pub, TOKENS.USDT);
  const bal = (address: `0x${string}`) => pub.readContract({ address: TOKENS.USDT, abi: erc20Abi, functionName: "balanceOf", args: [address] });
  const [held, float] = await Promise.all([bal(a.wallet), bal(agentAddress)]);
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  let pulled = 0n;
  let pulls = 0;
  for (const id of listJobs()) {
    try {
      for (const f of loadJob(id).funding ?? []) {
        if (Date.parse(f.at) >= dayStart.getTime()) {
          pulled += f.amount;
          pulls++;
        }
      }
    } catch {}
  }
  const used = pulled + parseUnits("0.02", dec) * BigInt(pulls + 1);
  const left = a.limit === undefined ? undefined : a.limit > used ? a.limit - used : 0n;
  return { a, dec, held, float, left };
}

function startRun(id: string) {
  const feed = feeds.get(id) ?? [];
  feeds.set(id, feed);
  const log = (msg: string) => feed.push({ t: new Date().toISOString(), msg });
  active.add(id);
  log("run started");
  runJob(id, liveRails(), { log })
    .then((j) => log(`run finished: ${j.lines.filter((l) => l.status === "paid").length} of ${j.lines.length} paid`))
    .catch((e) => log(`run stopped: ${(e as Error).message}`))
    .finally(() => active.delete(id));
}

function parseApproval(job: Job, body: any) {
  const ttlMinutes = Number(body.ttlMinutes ?? 15);
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 120) throw new HttpError(400, "Expiry must be 1 to 120 minutes");
  const cap = body.cap === undefined || body.cap === "" ? "" : String(body.cap).trim();
  if (cap) {
    try {
      if (parseUnits(cap, job.usdtDecimals) <= 0n) throw new Error();
    } catch {
      throw new HttpError(400, "Cap is not a positive number");
    }
  }
  return { cap, ttlMinutes };
}

// Refuses, before the passkey prompt, a plan the owner's Altana wallet cannot
// fund: better than an approval whose run then fails at the pull.
async function checkFunding(job: Job, cap: string) {
  const h = await altanaHeadroom();
  if (!h) return;
  const f = (v: bigint) => formatUnits(v, h.dec);
  if (h.a.expired) throw new HttpError(409, "Your Altana allowance has expired. Grant a new one, then approve again.");
  const most = cap ? parseUnits(cap, job.usdtDecimals) : defaultCap(job);
  const need = most > h.float ? most - h.float : 0n;
  if (need === 0n) return;
  if (need > h.held) {
    throw new HttpError(409, `Your Altana wallet holds ${f(h.held)} USD₮, but this plan may need up to ${f(need)}. Add USD₮ to it or lower the cap.`);
  }
  if (h.left !== undefined && need > h.left) {
    throw new HttpError(409, `Today's Altana limit has about ${f(h.left)} USD₮ left, and this plan may need up to ${f(need)}. Make the plan smaller or wait until 00:00 UTC.`);
  }
}

let publicCache: { at: number; body: unknown } | undefined;
function publicPayouts() {
  if (publicCache && Date.now() - publicCache.at < 15_000) return publicCache.body;
  const rows = [];
  for (const id of listJobs()) {
    let j: Job;
    try {
      j = loadJob(id);
    } catch {
      continue;
    }
    const sent = j.lines.filter(onChain);
    if (!j.mandate || sent.length === 0) continue;
    const paid = sent.filter((l) => l.status === "paid");
    rows.push({
      id: j.id,
      at: j.mandate.approvedAt,
      count: sent.length,
      paid: paid.length,
      symbols: [...new Set(sent.map((l) => l.symbol))],
      usdt: formatUnits(paid.reduce((a, l) => a + (l.takerPays ?? 0n), 0n), j.usdtDecimals),
      state: active.has(j.id)
        ? "running"
        : paid.length === sent.length
          ? "paid"
          : sent.some((l) => l.status === "needs_review")
            ? "needs_review"
            : paid.length
              ? "partly_paid"
              : "not_paid",
    });
  }
  rows.sort((x, y) => y.at.localeCompare(x.at));
  const body = { payouts: rows.slice(0, 8) };
  publicCache = { at: Date.now(), body };
  return body;
}

const GUEST_MAX_LINES = 10;
const guestHits = new Map<string, number[]>();
let guestGlobal: number[] = [];
function guestAllowed(ip: string): boolean {
  const now = Date.now();
  guestGlobal = guestGlobal.filter((t) => now - t < 60 * 60_000);
  const mine = (guestHits.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  if (mine.length >= 8 || guestGlobal.length >= 120) return false;
  mine.push(now);
  guestGlobal.push(now);
  guestHits.set(ip, mine);
  if (guestHits.size > 5_000) guestHits.clear();
  return true;
}
// Behind Caddy the caller is the first X-Forwarded-For entry.
const clientIp = (req: IncomingMessage) =>
  String(req.headers["x-forwarded-for"] ?? "").split(",")[0]!.trim() || req.socket.remoteAddress || "unknown";

function signIn(res: ServerResponse, status: number, body: unknown) {
  return send(res, status, body, "application/json", { "Set-Cookie": sessionCookie(newSession()) });
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://local");
  const path = url.pathname;
  const get = req.method === "GET";
  const post = req.method === "POST";

  // A browser POST must come from our own page. The session cookie is
  // SameSite=Strict already; this closes the gap for older browsers.
  if (req.method !== "GET" && req.headers.origin && req.headers.origin !== origin()) {
    return send(res, 403, { error: `Open this page at ${origin()}` });
  }

  if (get && (path === "/" || /^\/r\/[a-f0-9]{8}$/.test(path))) {
    // Passkeys are bound to one address, so send other spellings of it
    // (127.0.0.1 for localhost, say) to the one they were made for.
    const want = new URL(origin()).host;
    if (req.headers.host && req.headers.host !== want && !req.headers["x-forwarded-host"]) {
      return send(res, 302, "", "text/plain", { Location: `${origin()}${path}` });
    }
    return send(res, 200, page, "text/html; charset=utf-8");
  }
  if (get && path === "/api/health") return send(res, 200, { ok: true });
  if (get && (path === "/agent-registration.json" || path === "/.well-known/agent-registration.json")) {
    return send(res, 200, registrationFile(process.env.ERC8004_AGENT_ID || undefined), "application/json", { "Access-Control-Allow-Origin": "*" });
  }

  if (get && path === "/api/info") {
    // A slow Sepolia RPC must not hold up the balances: wait briefly, then
    // answer with whatever Self status is cached.
    const self = Promise.race([selfInfo(), new Promise<undefined>((r) => setTimeout(r, 1500))]).then((s) => s ?? selfCache?.body ?? null);
    const [celoBal, usdt, dec, selfNow] = await Promise.all([
      pub.getBalance({ address: agentAddress }),
      pub.readContract({ address: TOKENS.USDT, abi: erc20Abi, functionName: "balanceOf", args: [agentAddress] }),
      readDecimals(pub, TOKENS.USDT),
      self,
    ]);
    // The owner's Altana wallet holds the treasury when an allowance is set.
    let altana: unknown = null;
    const h = await altanaHeadroom().catch(() => undefined);
    if (h) {
      altana = {
        wallet: h.a.wallet,
        usdt: formatUnits(h.held, dec),
        limit: h.a.limit === undefined ? null : formatUnits(h.a.limit, dec),
        leftToday: h.left === undefined ? null : formatUnits(h.left, dec),
        period: h.a.period ?? null,
        expiresAt: h.a.expiresAt,
        expired: h.a.expired,
      };
    }
    return send(res, 200, {
      agent: agentAddress,
      altana,
      usdt: formatUnits(usdt, dec),
      celo: formatUnits(celoBal, 18),
      self: selfNow,
      erc8004: process.env.ERC8004_AGENT_ID || null,
    });
  }

  if (get && path === "/api/corridors") return send(res, 200, await corridors());

  // Shared receipt links. Same page, read only. An unapproved plan is
  // private, so it looks the same as a job that does not exist.
  const pr = path.match(/^\/api\/receipts\/([a-f0-9]{8})$/);
  if (get && pr) {
    let job: Job | undefined;
    try {
      job = loadJob(pr[1]!);
    } catch {}
    if (!job?.mandate) return send(res, 404, { error: "Receipt not found" });
    return send(res, 200, { job: view(job, true) });
  }

  // Guest mode: anyone may price a plan to see how the agent works. Nothing
  // is saved, contacts stay private, and only the owner can approve. Rate
  // limited per address and overall, since each line asks Textile for a price.
  if (post && path === "/api/guest/plan") {
    if (!guestAllowed(clientIp(req))) throw new HttpError(429, "Too many guest plans for now. Try again in a few minutes.");
    const body = await readBody(req);
    const unread: string[] = [];
    let text = typeof body.text === "string" ? body.text : "";
    if (typeof body.csv === "string") {
      const r = csvToText(body.csv);
      unread.push(...r.errors);
      text = r.text;
    }
    if (!text.trim()) throw new HttpError(400, unread.join(" ") || "Say who to pay");
    if (text.length > 2_000) throw new HttpError(400, "Guest plans are limited to a few lines");
    const { lines, errors } = parseIntent(text, []);
    unread.push(...errors);
    if (lines.length === 0) throw new HttpError(422, unread.join(" ") || "No payouts found");
    if (lines.length > GUEST_MAX_LINES) throw new HttpError(400, `Guest plans are limited to ${GUEST_MAX_LINES} payouts`);
    const job = await buildJob(text, lines, pub);
    return send(res, 200, { job: { ...view(job), guest: true }, unread });
  }

  // Public activity for guests and judges: approved runs that reached the
  // chain, newest first. No names, no drafts, no cancelled or refused lines,
  // only what anyone can already read on Celoscan. Each links to its receipt.
  if (get && path === "/api/public/payouts") return send(res, 200, publicPayouts());

  // Passkey sign in.
  if (get && path === "/api/auth/state") return send(res, 200, { passkeys: passkeyCount() > 0, signedIn: signedIn(req) });
  if (post && path === "/api/auth/login/options") return send(res, 200, await assertionOptions("login"));
  if (post && path === "/api/auth/login/verify") {
    await verifyAssertion((await readBody(req)).response, "login");
    return signIn(res, 200, { ok: true });
  }
  if (post && path === "/api/auth/logout") {
    endSession(cookie(req, SESSION_COOKIE));
    return send(res, 200, { ok: true }, "application/json", { "Set-Cookie": sessionCookie("", true) });
  }
  // Enrolling a passkey needs the setup code, or an existing session to add
  // a second device.
  if (post && path.startsWith("/api/auth/register/")) {
    if (!authed(req)) return send(res, 401, { error: "The setup code was not accepted" });
    if (path === "/api/auth/register/options") return send(res, 200, await registrationOptions());
    if (path === "/api/auth/register/verify") {
      await verifyRegistration((await readBody(req)).response);
      return signIn(res, 200, { ok: true });
    }
  }

  if (!path.startsWith("/api/")) return send(res, 404, { error: "Not found" });
  if (!authed(req)) return send(res, 401, { error: "Sign in required" });

  if (get && path === "/api/contacts") return send(res, 200, { contacts: listContacts() });
  if (post && path === "/api/contacts") {
    try {
      return send(res, 200, { contact: addContact(await readBody(req)) });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, (e as Error).message);
    }
  }
  const dc = path.match(/^\/api\/contacts\/([a-f0-9]{8})$/);
  if (req.method === "DELETE" && dc) {
    removeContact(dc[1]!);
    return send(res, 200, { ok: true });
  }

  if (post && path === "/api/plan") {
    const body = await readBody(req);
    const unread: string[] = [];
    let text: string;
    if (typeof body.csv === "string") {
      const r = csvToText(body.csv);
      unread.push(...r.errors);
      text = r.text;
    } else text = typeof body.text === "string" ? body.text : "";
    if (!text.trim()) throw new HttpError(400, unread.join(" ") || "Say who to pay");
    if (text.length > 12_000) throw new HttpError(400, "Request too long");
    const { lines, errors } = parseIntent(text, listContacts());
    unread.push(...errors);
    if (lines.length === 0) throw new HttpError(422, unread.join(" ") || "No payouts found");
    if (lines.length > MAX_LINES) throw new HttpError(400, `At most ${MAX_LINES} payouts per plan`);
    const job = await buildJob(text, lines, pub);
    saveJob(job);
    return send(res, 200, { job: view(job), unread });
  }

  // Recent payouts for the owner's page, newest first.
  if (get && path === "/api/jobs") {
    const jobs: Job[] = [];
    for (const id of listJobs()) {
      try {
        jobs.push(loadJob(id));
      } catch {}
    }
    jobs.sort((x, y) => y.createdAt.localeCompare(x.createdAt));
    return send(res, 200, {
      jobs: jobs.slice(0, 8).map((j) => {
        const live = j.lines.filter((l) => l.status !== "refused");
        const paid = live.filter((l) => l.status === "paid").length;
        const state = active.has(j.id)
          ? "running"
          : j.cancelledAt && !paid
            ? "cancelled"
            : !j.mandate
            ? "draft"
            : paid && paid === live.length
              ? "paid"
              : paid
                ? "partly_paid"
                : live.some((l) => l.status === "needs_review")
                  ? "needs_review"
                  : "not_paid";
        return {
          id: j.id,
          createdAt: j.createdAt,
          names: live.map((l) => l.label || `${l.recipient.slice(0, 6)}...${l.recipient.slice(-4)}`).slice(0, 3),
          count: live.length,
          paid,
          symbols: [...new Set(live.map((l) => l.symbol))],
          state,
          usdt: formatUnits(j.mandate ? j.mandate.spentUsdt : estimatedTotal(j), j.usdtDecimals),
        };
      }),
    });
  }

  const m = path.match(/^\/api\/jobs\/([a-f0-9]{8})(?:\/(approve|cancel|retry)(?:\/(options))?)?$/);
  if (!m) return send(res, 404, { error: "Not found" });
  const id = m[1]!;

  if (get && !m[2]) return send(res, 200, { job: view(loadJob(id)) });

  // Approving asks for the passkey again. The challenge carries this job,
  // cap and expiry, so the signature covers exactly this decision.
  // Cancel: a draft is closed for good; a run stops every payout nothing has
  // been sent for, while one already on chain finishes.
  if (post && m[2] === "cancel" && !m[3]) {
    const job = loadJob(id);
    if (active.has(id)) {
      requestCancel(id);
      feeds.get(id)?.push({ t: new Date().toISOString(), msg: "cancel requested by the owner" });
      return send(res, 202, { job: view(job) });
    }
    if (!job.lines.some((l) => l.status === "planned" || l.status === "failed")) throw new HttpError(409, "Nothing left to cancel");
    cancelLines(job);
    saveJob(job);
    return send(res, 200, { job: view(job) });
  }

  // Retry runs the failed lines again under the mandate already approved, so
  // no new passkey: the cap, the recipients and the expiry still bind, and
  // the run skips paid lines. An expired mandate needs a new plan.
  if (post && m[2] === "retry" && !m[3]) {
    const job = loadJob(id);
    if (!job.mandate) throw new HttpError(409, "Approve the plan first");
    if (job.cancelledAt) throw new HttpError(409, "This plan was cancelled");
    if (active.has(id)) throw new HttpError(409, "Already running");
    if (Date.parse(job.mandate.expiresAt) <= Date.now()) throw new HttpError(409, "The approval has expired. Start a new payout for the lines that failed.");
    if (!job.lines.some((l) => l.status === "failed")) throw new HttpError(409, "Nothing to retry");
    startRun(id);
    return send(res, 202, { job: view(loadJob(id)) });
  }

  if (post && m[2] === "approve" && m[3]) {
    const job = loadJob(id);
    if (job.mandate) throw new HttpError(409, "Already approved");
    const ctx = { jobId: id, ...parseApproval(job, await readBody(req)) };
    await checkFunding(job, ctx.cap);
    if (passkeyCount() === 0) return send(res, 200, { passkey: false });
    return send(res, 200, { passkey: true, options: await assertionOptions("approve", ctx) });
  }

  if (post && m[2] === "approve") {
    const body = await readBody(req);
    const job = loadJob(id);
    let approval: { cap: string; ttlMinutes: number };
    let approvedBy = "owner (setup code)";
    if (passkeyCount() > 0) {
      if (!body.assertion) throw new HttpError(401, "Approve with your passkey");
      const { passkey, ctx } = await verifyAssertion(body.assertion, "approve");
      if (!ctx || ctx.jobId !== id) throw new HttpError(401, "That passkey approval was for a different plan");
      approval = ctx;
      approvedBy = `owner (passkey ${passkey.id.slice(0, 8)})`;
    } else {
      approval = parseApproval(job, body);
    }
    await checkFunding(job, approval.cap);
    try {
      approve(job, {
        approvedBy,
        ttlMinutes: approval.ttlMinutes,
        capUsdt: approval.cap ? parseUnits(approval.cap, job.usdtDecimals) : undefined,
      });
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
    saveJob(job);
    if (!active.has(id)) startRun(id);
    return send(res, 202, { job: view(loadJob(id)) });
  }

  return send(res, 405, { error: "Method not allowed" });
}

createServer((req, res) => {
  route(req, res).catch((e) => {
    const status = e instanceof HttpError ? e.status : e instanceof AuthError ? 401 : /not found/i.test(e?.message) ? 404 : 500;
    // Internal errors stay in the server log. The page gets a short message.
    if (status === 500) console.error(e);
    send(res, status, { error: status === 500 ? "Something went wrong, check the server log" : e.message });
  });
}).listen(PORT, HOST, () => {
  // Warm the Self registry cache so the first page load shows the badge.
  selfInfo().catch(() => {});
  console.log(`payout agent on ${origin()} (listening ${HOST}:${PORT}), agent ${agentAddress}`);
});
