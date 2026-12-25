#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import process from "node:process";

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function option(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1] ?? fallback;
}

function required(name) {
  const value = option(name);
  if (!value) throw new Error(`Missing required --${name}`);
  return value;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function main() {
  const workspace = fs.realpathSync(option("workspace", process.cwd()));
  const privateKeyPath = path.resolve(required("private-key"));
  const owner = required("owner");
  const operations = String(option("operations", "read")).split(",").map((value) => value.trim()).filter(Boolean);
  const expiresMinutes = Number(option("expires-in-minutes", "30"));
  if (!operations.includes("read") || operations.some((value) => !["read", "write"].includes(value))) {
    throw new Error("--operations must be read or read,write");
  }
  if (!Number.isInteger(expiresMinutes) || expiresMinutes < 1 || expiresMinutes > 1440) {
    throw new Error("--expires-in-minutes must be between 1 and 1440");
  }
  const stat = fs.statSync(privateKeyPath);
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    throw new Error("Private key permissions are too broad; require mode 0600.");
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privateKeyPath));
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Owner key must be Ed25519.");
  const issued = new Date();
  const record = {
    version: "sovereignty-workspace-consent/1",
    owner,
    workspace_root: workspace,
    repository: git(workspace, ["remote", "get-url", "origin"]),
    branch: git(workspace, ["branch", "--show-current"]),
    provider: "grok",
    executor: "grok-cli",
    execution_environment: "local-process",
    sandbox: "none",
    operations,
    issued_at: issued.toISOString(),
    expires_at: new Date(issued.getTime() + expiresMinutes * 60_000).toISOString(),
    nonce: crypto.randomBytes(24).toString("hex")
  };
  record.signature = crypto.sign(null, Buffer.from(canonical(record), "utf8"), privateKey).toString("base64");

  const destination = path.join(workspace, ".grok-build", "owner-consent.json");
  const directory = path.dirname(destination);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.owner-consent.${process.pid}.tmp`);
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(record, null, 2)}\\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, destination);
  const dirFd = fs.openSync(directory, "r");
  try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  process.stdout.write(`OWNER_CONSENT_CREATED ${destination}\\nEXPIRES_AT ${record.expires_at}\\nOPERATIONS ${operations.join(",")}\\n`);
}

try { main(); } catch (error) {
  process.stderr.write(`OWNER_CONSENT_NOT_CREATED: ${error.message}\\n`);
  process.exitCode = 1;
}
