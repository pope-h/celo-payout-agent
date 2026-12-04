import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Job } from "./types.js";

// One JSON file per job, written atomically. Amounts are bigint, stored
// as tagged strings so nothing passes through a JS number.
const dir = () => process.env.DATA_DIR ?? "data/jobs";

const replacer = (_: string, v: unknown) => (typeof v === "bigint" ? { __bigint: v.toString() } : v);
const reviver = (_: string, v: any) =>
  v && typeof v === "object" && typeof v.__bigint === "string" ? BigInt(v.__bigint) : v;

const path = (id: string) => {
  if (!/^[a-f0-9]{8}$/.test(id)) throw new Error("Bad job id");
  return join(dir(), `${id}.json`);
};

export function saveJob(job: Job): void {
  mkdirSync(dir(), { recursive: true });
  const tmp = `${path(job.id)}.tmp`;
  writeFileSync(tmp, JSON.stringify(job, replacer, 2));
  renameSync(tmp, path(job.id));
}

export function loadJob(id: string): Job {
  try {
    return JSON.parse(readFileSync(path(id), "utf8"), reviver) as Job;
  } catch (e) {
    throw new Error(`Job ${id} not found`);
  }
}

export function listJobs(): string[] {
  try {
    return readdirSync(dir()).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  } catch {
    return [];
  }
}
