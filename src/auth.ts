import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { dataRoot } from "./contacts.js";

// Owner sign in with passkeys: Face ID, Touch ID, Windows Hello or a phone.
// No passwords, no third party account. The OWNER_TOKEN from the server's
// environment is only a setup code: it enrols the owner's first passkey and
// can enrol a new one if a device is lost.

export interface Passkey {
  id: string; // base64url credential id
  publicKey: string; // base64url COSE key
  counter: number;
  transports?: string[];
  createdAt: string;
  lastUsedAt?: string;
}

interface AuthFile {
  userId: string; // base64url, random, stable for this owner
  passkeys: Passkey[];
}

// The browser checks the passkey against this origin, so it must be the
// address people actually open: http://localhost:8787 locally (not
// 127.0.0.1, which passkeys do not accept) or the public https address.
export const origin = () => (process.env.PUBLIC_ORIGIN ?? `http://localhost:${process.env.PORT ?? 8787}`).replace(/\/$/, "");
export const rpID = () => new URL(origin()).hostname;

const file = () => join(dataRoot(), "auth.json");

function load(): AuthFile {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as AuthFile;
  } catch {
    return { userId: randomBytes(16).toString("base64url"), passkeys: [] };
  }
}

function save(a: AuthFile) {
  mkdirSync(dataRoot(), { recursive: true });
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(a, null, 2), { mode: 0o600 });
  renameSync(tmp, file());
}

export const passkeyCount = () => load().passkeys.length;

// Challenges are single use and short lived. An approval challenge also
// carries exactly what is being approved, so the passkey signs that decision
// and nothing else.
export interface ApproveContext {
  jobId: string;
  cap: string;
  ttlMinutes: number;
}
type Purpose = "register" | "login" | "approve";
const challenges = new Map<string, { purpose: Purpose; exp: number; ctx?: ApproveContext }>();
const CHALLENGE_MS = 3 * 60_000;

function remember(challenge: string, purpose: Purpose, ctx?: ApproveContext) {
  const now = Date.now();
  for (const [k, v] of challenges) if (v.exp < now) challenges.delete(k);
  if (challenges.size > 200) throw new Error("Too many sign in attempts, try again shortly");
  challenges.set(challenge, { purpose, exp: now + CHALLENGE_MS, ctx });
}

// Takes the challenge out of the browser's signed client data and spends it.
function claim(response: { response: { clientDataJSON: string } }, purpose: Purpose) {
  let challenge: string;
  try {
    challenge = JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString("utf8")).challenge;
  } catch {
    throw new AuthError("Passkey response is malformed");
  }
  const c = challenges.get(challenge);
  challenges.delete(challenge);
  if (!c || c.purpose !== purpose || c.exp < Date.now()) throw new AuthError("Passkey request expired, try again");
  return { challenge, ctx: c.ctx };
}

export class AuthError extends Error {}

export async function registrationOptions() {
  const a = load();
  const opts = await generateRegistrationOptions({
    rpName: "Payout Agent",
    rpID: rpID(),
    userName: "owner",
    userDisplayName: "Payout Agent owner",
    userID: Buffer.from(a.userId, "base64url"),
    attestationType: "none",
    excludeCredentials: a.passkeys.map((p) => ({ id: p.id, transports: p.transports as never })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  remember(opts.challenge, "register");
  return opts;
}

export async function verifyRegistration(response: RegistrationResponseJSON): Promise<Passkey> {
  const { challenge } = claim(response, "register");
  const r = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: origin(),
    expectedRPID: rpID(),
    requireUserVerification: true,
  }).catch((e: Error) => {
    throw new AuthError(`Passkey was not accepted: ${e.message}`);
  });
  if (!r.verified) throw new AuthError("Passkey was not accepted");
  const c = r.registrationInfo.credential;
  const a = load();
  const pk: Passkey = {
    id: c.id,
    publicKey: Buffer.from(c.publicKey).toString("base64url"),
    counter: c.counter,
    transports: c.transports,
    createdAt: new Date().toISOString(),
  };
  a.passkeys = [...a.passkeys.filter((p) => p.id !== pk.id), pk];
  save(a);
  return pk;
}

export async function assertionOptions(purpose: "login" | "approve", ctx?: ApproveContext) {
  const a = load();
  if (!a.passkeys.length) throw new AuthError("No passkey is set up yet");
  const opts = await generateAuthenticationOptions({
    rpID: rpID(),
    allowCredentials: a.passkeys.map((p) => ({ id: p.id, transports: p.transports as never })),
    userVerification: "required",
  });
  remember(opts.challenge, purpose, ctx);
  return opts;
}

// Checks a passkey signature. Returns the passkey used and, for an
// approval, the exact cap and expiry that were signed for.
export async function verifyAssertion(response: AuthenticationResponseJSON, purpose: "login" | "approve") {
  const { challenge, ctx } = claim(response, purpose);
  const a = load();
  const pk = a.passkeys.find((p) => p.id === response.id);
  if (!pk) throw new AuthError("This passkey is not registered for this agent");
  const r = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: origin(),
    expectedRPID: rpID(),
    requireUserVerification: true,
    credential: { id: pk.id, publicKey: Buffer.from(pk.publicKey, "base64url"), counter: pk.counter, transports: pk.transports as never },
  }).catch((e: Error) => {
    throw new AuthError(`Passkey was not accepted: ${e.message}`);
  });
  if (!r.verified) throw new AuthError("Passkey was not accepted");
  pk.counter = r.authenticationInfo.newCounter;
  pk.lastUsedAt = new Date().toISOString();
  save(a);
  return { passkey: pk, ctx };
}

// Sessions live in memory: a restart signs the owner out, which is fine for
// one owner and means no session secret ever touches disk.
const SESSION_MS = 12 * 60 * 60_000;
const sessions = new Map<string, number>();

export function newSession(): string {
  const now = Date.now();
  for (const [k, exp] of sessions) if (exp < now) sessions.delete(k);
  const id = randomBytes(32).toString("base64url");
  sessions.set(id, now + SESSION_MS);
  return id;
}

export function validSession(id: string | undefined): boolean {
  if (!id) return false;
  const exp = sessions.get(id);
  if (!exp || exp < Date.now()) {
    sessions.delete(id);
    return false;
  }
  return true;
}

export const endSession = (id: string | undefined) => void (id && sessions.delete(id));

export const SESSION_COOKIE = "pa_session";
export function sessionCookie(id: string, clear = false) {
  const secure = origin().startsWith("https://") ? "; Secure" : "";
  return `${SESSION_COOKIE}=${clear ? "" : id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : SESSION_MS / 1000}${secure}`;
}
