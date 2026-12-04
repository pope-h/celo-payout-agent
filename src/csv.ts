// Reads a payout spreadsheet saved as CSV and turns it into the same one
// line per payout text the composer uses. Keeping one format means a CSV
// goes through exactly the same checks, pricing and approval as typed text,
// and the owner sees the lines before anything is priced.

export const CSV_MAX_ROWS = 50;

// RFC 4180 style: quoted fields, doubled quotes, commas and newlines inside quotes.
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.map((r) => r.map((f) => f.trim())).filter((r) => r.some(Boolean));
}

const HEADERS: Record<string, "name" | "to" | "amount" | "currency"> = {
  name: "name", label: "name", recipient_name: "name",
  address: "to", wallet: "to", recipient: "to", contact: "to", to: "to", wallet_address: "to",
  amount: "amount", value: "amount",
  currency: "currency", ccy: "currency",
};

export function csvToText(csv: string): { text: string; errors: string[] } {
  const rows = parseCsvRows(csv);
  const errors: string[] = [];
  if (!rows.length) return { text: "", errors: ["The file has no rows"] };

  // A header row names the columns. Without one, assume the template order.
  let cols = { name: 0, to: 1, amount: 2, currency: 3 };
  const head = rows[0]!.map((h) => HEADERS[h.toLowerCase().replace(/[\s-]+/g, "_")]);
  if (head.includes("amount")) {
    const pick = (k: string) => head.indexOf(k as never);
    cols = { name: pick("name"), to: pick("to"), amount: pick("amount"), currency: pick("currency") };
    rows.shift();
    if (cols.to < 0) return { text: "", errors: ["The file needs an address or contact column"] };
  }
  if (rows.length > CSV_MAX_ROWS) errors.push(`Only the first ${CSV_MAX_ROWS} rows were read`);

  const lines: string[] = [];
  rows.slice(0, CSV_MAX_ROWS).forEach((r, i) => {
    const get = (c: number) => (c >= 0 ? (r[c] ?? "") : "").replace(/[\n;]+/g, " ").trim();
    const name = get(cols.name);
    const to = get(cols.to);
    const amount = get(cols.amount).replace(/,/g, "");
    const currency = get(cols.currency);
    if (!to) return void errors.push(`Row ${i + 1}: no address or contact`);
    if (!/^\d+(\.\d+)?$/.test(amount)) return void errors.push(`Row ${i + 1}: amount "${get(cols.amount)}" is not a number`);
    // An address keeps its name as the label. A contact name stands alone.
    lines.push(/^0x/i.test(to) ? [name, to, amount, currency].filter(Boolean).join(" ") : [to, amount, currency].filter(Boolean).join(" "));
  });
  return { text: lines.join("\n"), errors };
}
