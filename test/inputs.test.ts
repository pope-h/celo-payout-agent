import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { addContact, listContacts, matchContact, removeContact } from "../src/contacts.js";
import { csvToText, parseCsvRows } from "../src/csv.js";
import { parseIntent } from "../src/plan.js";

const ADA = "0x1111111111111111111111111111111111111111";
const OBI = "0x2222222222222222222222222222222222222222";
const CHECKSUMMED = "0xF78A9A1b314E5a415c25E3dF9FDdD66A84a0bCE1";

beforeEach(() => {
  process.env.DATA_ROOT = mkdtempSync(join(tmpdir(), "payout-root-"));
});

describe("contacts", () => {
  it("saves, lists and removes a contact", () => {
    const c = addContact({ name: " Ada  Lovelace ", address: ADA, currency: "ngn" });
    expect(c.name).toBe("Ada Lovelace");
    expect(c.currency).toBe("NGN");
    expect(listContacts()).toHaveLength(1);
    removeContact(c.id);
    expect(listContacts()).toHaveLength(0);
  });

  it("refuses bad input instead of guessing", () => {
    expect(() => addContact({ name: "Ada", address: "0x123" })).toThrow(/not valid/);
    expect(() => addContact({ name: "Ada", address: CHECKSUMMED.replace("F78A", "f78A") })).toThrow(/not valid/);
    expect(() => addContact({ name: "Ada", address: "0x0000000000000000000000000000000000000000" })).toThrow(/not valid/);
    expect(() => addContact({ name: "<script>", address: ADA })).toThrow(/Name/);
    expect(() => addContact({ name: "Ada", address: ADA, currency: "COP" })).toThrow(/Currency/);
    addContact({ name: "Ada", address: ADA });
    expect(() => addContact({ name: "ada", address: OBI })).toThrow(/already exists/);
  });

  it("matches the longest name at the start of a line only", () => {
    const all = [addContact({ name: "Ada", address: ADA }), addContact({ name: "Ada Obi", address: OBI })];
    expect(matchContact("Pay Ada Obi 50 NGN", all)?.contact.address).toBe(OBI);
    expect(matchContact("send to ada 50 NGN", all)?.contact.address).toBe(ADA);
    expect(matchContact("Adaeze 50 NGN", all)).toBeUndefined();
    expect(matchContact("Bruno 50 NGN", all)).toBeUndefined();
  });
});

describe("parseIntent with contacts", () => {
  it("resolves a saved name and falls back to its usual currency", () => {
    const all = [addContact({ name: "Ada", address: ADA, currency: "NGN" }), addContact({ name: "Obi", address: OBI })];
    const { lines, errors } = parseIntent("Ada 1,500\nObi 6 BRL\nPay Zed 5 NGN", all);
    expect(lines).toEqual([
      { label: "Ada", recipient: ADA, currency: "NGN", amount: "1500" },
      { label: "Obi", recipient: OBI, currency: "BRL", amount: "6" },
    ]);
    expect(errors[0]).toMatch(/No wallet address or saved contact/);
  });

  it("keeps addresses working without any contacts", () => {
    const { lines } = parseIntent(`Bruno ${OBI} 6 BRL`);
    expect(lines[0]).toEqual({ label: "Bruno", recipient: OBI, currency: "BRL", amount: "6" });
  });
});

describe("csv", () => {
  it("parses quotes, commas inside quotes and CRLF", () => {
    expect(parseCsvRows('a,"b, c","say ""hi"""\r\n1,2,3\n')).toEqual([["a", "b, c", 'say "hi"'], ["1", "2", "3"]]);
  });

  it("reads a file with a header in any column order", () => {
    const { text, errors } = csvToText(`currency,amount,wallet,name\nNGN,"1,500",${ADA},Ada\nBRL,6,Obi,\n`);
    expect(text).toBe(`Ada ${ADA} 1500 NGN\nObi 6 BRL`);
    expect(errors).toEqual([]);
  });

  it("reads the template order without a header and reports bad rows", () => {
    const { text, errors } = csvToText(`Ada,${ADA},10,NGN\nBob,${OBI},ten,BRL\nCid,,5,NGN`);
    expect(text).toBe(`Ada ${ADA} 10 NGN`);
    expect(errors).toEqual(['Row 2: amount "ten" is not a number', "Row 3: no address or contact"]);
  });

  it("cannot smuggle extra payout lines through a cell", () => {
    const { text } = csvToText(`Ada,${ADA},10,"NGN\n${OBI} 999 NGN"`);
    expect(text.split("\n")).toHaveLength(1);
  });

  it("round trips through the same parser as typed text", () => {
    const { text } = csvToText(`name,address,amount,currency\nAda,${ADA},10,NGN`);
    expect(parseIntent(text).lines).toEqual([{ label: "Ada", recipient: ADA, currency: "NGN", amount: "10" }]);
  });
});
