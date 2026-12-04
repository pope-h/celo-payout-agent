import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAddress, zeroAddress, type Address } from "viem";

// The owner's address book. Saving a wallet once means a payout can say
// "Ada 1,500 NGN" instead of a 42 character address, which is what makes
// this usable for people who do not live in crypto.
export interface Contact {
  id: string;
  name: string;
  address: Address;
  currency?: string; // default payout currency code, e.g. NGN
  createdAt: string;
}

export const CURRENCIES = ["NGN", "BRL", "ARS", "IDR"] as const;

export const dataRoot = () => process.env.DATA_ROOT ?? "data";
const file = () => join(dataRoot(), "contacts.json");

export function listContacts(): Contact[] {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as Contact[];
  } catch {
    return [];
  }
}

function save(all: Contact[]) {
  mkdirSync(dirname(file()), { recursive: true });
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2));
  renameSync(tmp, file());
}

// Names are matched against free text, so keep them to plain words and
// make them unique regardless of case.
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,39}$/u;

export function addContact(input: { name?: unknown; address?: unknown; currency?: unknown }): Contact {
  const name = String(input.name ?? "").trim().replace(/\s+/g, " ");
  if (!NAME.test(name)) throw new Error("Name must be 1 to 40 letters, numbers, spaces, dots or dashes");
  if (/^0x/i.test(name)) throw new Error("Name cannot look like an address");
  const raw = String(input.address ?? "").trim();
  let address: Address;
  try {
    address = getAddress(raw);
    // Mixed case means the sender meant a checksum, so it has to match.
    if (raw !== raw.toLowerCase() && address !== raw) throw new Error();
  } catch {
    throw new Error("Wallet address is not valid");
  }
  if (address === zeroAddress) throw new Error("Wallet address is not valid");
  const cur = String(input.currency ?? "").trim().toUpperCase();
  if (cur && !(CURRENCIES as readonly string[]).includes(cur)) throw new Error(`Currency must be one of ${CURRENCIES.join(", ")}`);

  const all = listContacts();
  if (all.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw new Error(`A contact named ${name} already exists`);
  if (all.length >= 500) throw new Error("Contact book is full");
  const c: Contact = { id: randomBytes(4).toString("hex"), name, address, currency: cur || undefined, createdAt: new Date().toISOString() };
  save([...all, c]);
  return c;
}

export function removeContact(id: string): void {
  const all = listContacts();
  const next = all.filter((c) => c.id !== id);
  if (next.length === all.length) throw new Error("Contact not found");
  save(next);
}

// Finds the contact a payout line starts with. Longest name first, so
// "Ada Obi" wins over "Ada" when both exist.
export function matchContact(text: string, contacts: Contact[]): { contact: Contact; rest: string } | undefined {
  const t = text.replace(/^\s*(pay|send)\s+(to\s+)?/i, "").trim();
  const sorted = [...contacts].sort((a, b) => b.name.length - a.name.length);
  for (const c of sorted) {
    const n = c.name.toLowerCase();
    if (t.toLowerCase().startsWith(n) && !/[\p{L}\p{N}]/u.test(t.charAt(n.length))) {
      return { contact: c, rest: t.slice(n.length) };
    }
  }
  return undefined;
}
