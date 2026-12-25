import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REQUIRED_SANDBOX = "none";
const REQUIRED_EXECUTION_ENVIRONMENT = "local-process";
const REQUIRED_PROVIDER = "grok";
const REQUIRED_EXECUTOR = "grok-cli";

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function gitValue(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function deny(message) {
  throw new Error(`OWNER_CONSENT_DENIED: ${message}. No provider process was started.`);
}

export function verifyWorkspaceConsent({ cwd, consentFile, operation, env = process.env, now = Date.now() }) {
  const workspace = fs.realpathSync(cwd);
  const file = path.resolve(workspace, consentFile || ".grok-build/owner-consent.json");
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) deny(`signed consent file is missing: ${file}`);

  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    deny(`consent JSON cannot be read: ${error.message}`);
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) deny("consent must be a JSON object");

  const signature = record.signature;
  if (typeof signature !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) deny("missing or malformed Ed25519 signature");
  const publicKeyPem = String(env.GROK_OWNER_CONSENT_PUBLIC_KEY || "").replace(/\\n/g, "\n");
  if (!publicKeyPem.includes("BEGIN PUBLIC KEY")) deny("GROK_OWNER_CONSENT_PUBLIC_KEY must contain the pinned owner Ed25519 public key PEM");

  const unsigned = { ...record };
  delete unsigned.signature;
  let validSignature = false;
  try {
    validSignature = crypto.verify(null, Buffer.from(canonical(unsigned), "utf8"), publicKeyPem, Buffer.from(signature, "base64"));
  } catch {
    deny("owner public key or signature is invalid");
  }
  if (!validSignature) deny("owner signature verification failed");

  const expected = {
    version: "sovereignty-workspace-consent/1",
    workspace_root: workspace,
    repository: gitValue(workspace, ["remote", "get-url", "origin"]),
    branch: gitValue(workspace, ["branch", "--show-current"]),
    provider: REQUIRED_PROVIDER,
    executor: REQUIRED_EXECUTOR,
    execution_environment: REQUIRED_EXECUTION_ENVIRONMENT,
    sandbox: REQUIRED_SANDBOX
  };
  for (const [key, value] of Object.entries(expected)) {
    if (record[key] !== value) deny(`consent ${key} mismatch (expected ${JSON.stringify(value)})`);
  }

  if (!Array.isArray(record.operations) || !record.operations.includes("read")) deny("consent does not authorize workspace read");
  if (operation === "write" && !record.operations.includes("write")) deny("consent does not authorize workspace write");
  if (typeof record.owner !== "string" || !record.owner.trim()) deny("consent owner is missing");
  if (typeof record.nonce !== "string" || record.nonce.length < 16) deny("consent nonce must contain at least 16 characters");
  if (typeof record.issued_at !== "string" || typeof record.expires_at !== "string") deny("consent validity window is missing");
  const issued = Date.parse(record.issued_at);
  const expires = Date.parse(record.expires_at);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now || expires <= now || expires <= issued) {
    deny("consent is expired or has an invalid validity window");
  }

  // These markers identify known hosted execution contexts. A signed consent for
  // a local process must never be replayed inside a hosted runner or Vercel.
  if (env.VERCEL || env.GITHUB_ACTIONS || env.CODESPACES) deny("hosted execution environment detected");
  if (env.SOVEREIGN_EXECUTION_ENVIRONMENT !== REQUIRED_EXECUTION_ENVIRONMENT) {
    deny("trusted launcher has not attested SOVEREIGN_EXECUTION_ENVIRONMENT=local-process");
  }
  if (env.SOVEREIGN_SANDBOX !== REQUIRED_SANDBOX) {
    deny("trusted launcher has not attested SOVEREIGN_SANDBOX=none");
  }
  if (env.GROK_SANDBOX && env.GROK_SANDBOX !== "none") deny("non-none Grok sandbox detected");

  return Object.freeze({
    owner: record.owner,
    operation,
    repository: expected.repository,
    branch: expected.branch,
    workspace_root: workspace,
    provider: REQUIRED_PROVIDER,
    executor: REQUIRED_EXECUTOR,
    execution_environment: REQUIRED_EXECUTION_ENVIRONMENT,
    sandbox: REQUIRED_SANDBOX,
    nonce: record.nonce,
    expires_at: record.expires_at
  });
}
