#!/usr/bin/env node
// #558: fail CI on high or critical advisories in a package's production
// dependencies, unless the advisory is in .github/audit-allowlist.json with
// a reason and an expiry date that hasn't passed.
//
//   node .github/scripts/npm-audit.mjs backend
//   node .github/scripts/npm-audit.mjs frontend
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkg = process.argv[2];
if (!pkg) {
  console.error("usage: npm-audit.mjs <package dir>");
  process.exit(2);
}
const FAIL_ON = new Set(["high", "critical"]);

let raw;
try {
  raw = execFileSync("npm", ["audit", "--omit=dev", "--json"], { cwd: resolve(root, pkg), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
} catch (err) {
  raw = err.stdout; // npm audit exits non-zero when it finds anything
}
const report = JSON.parse(raw || "{}");
if (report.error) {
  console.error(`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
  process.exit(2);
}

const allowlist = JSON.parse(readFileSync(resolve(root, ".github/audit-allowlist.json"), "utf8"));
const today = new Date().toISOString().slice(0, 10);
const allowed = new Map();
const expired = [];
for (const entry of allowlist.advisories ?? []) {
  if (!entry.id || !entry.reason || !entry.expires) {
    console.error(`allowlist entry needs id, reason and expires: ${JSON.stringify(entry)}`);
    process.exit(2);
  }
  if (entry.packages && !entry.packages.includes(pkg)) continue;
  if (entry.expires < today) expired.push(entry);
  else allowed.set(entry.id, entry);
}

const findings = [];
for (const [name, vuln] of Object.entries(report.vulnerabilities ?? {})) {
  for (const via of vuln.via ?? []) {
    if (typeof via !== "object" || !FAIL_ON.has(via.severity)) continue;
    const id = (via.url ?? "").split("/").pop() || String(via.source);
    findings.push({ id, name, severity: via.severity, title: via.title, url: via.url });
  }
}

const unique = [...new Map(findings.map((f) => [`${f.id}:${f.name}`, f])).values()];
const blocking = unique.filter((f) => !allowed.has(f.id));
for (const f of unique.filter((f) => allowed.has(f.id))) {
  console.log(`allowed until ${allowed.get(f.id).expires}: ${f.severity} ${f.name} ${f.id} (${allowed.get(f.id).reason})`);
}
for (const e of expired) console.log(`::warning::allowlist entry ${e.id} expired on ${e.expires}; fix it or renew with a reason`);
for (const f of blocking) console.log(`::error::${f.severity} ${f.name}: ${f.title} ${f.url ?? ""}`);

const counts = report.metadata?.vulnerabilities ?? {};
console.log(`${pkg}: ${counts.critical ?? 0} critical, ${counts.high ?? 0} high, ${counts.moderate ?? 0} moderate (production deps); ${blocking.length} blocking`);
process.exit(blocking.length ? 1 : 0);
