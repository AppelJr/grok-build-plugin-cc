import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { buildEnv, installFakeGrok } from "./fake-grok-fixture.mjs";
import { initGitRepo, makeTempDir, run } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ROOT = path.join(ROOT, "plugins", "grok-build");
const SCRIPT = path.join(PLUGIN_ROOT, "scripts", "grok-bridge.mjs");

function pluginDataEnv(pluginDataDir, binDir, extra = {}) {
  return buildEnv(binDir, {
    CLAUDE_PLUGIN_DATA: pluginDataDir,
    ...extra
  });
}

function lastFakeGrokArgv(logPath) {
  const lines = fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const printRun = [...lines].reverse().find((entry) => entry.argv?.includes("-p"));
  assert.ok(printRun, "expected a headless grok -p invocation");
  return printRun.argv;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function setupRepo() {
  const repo = makeTempDir();
  const binDir = makeTempDir();
  const pluginDataDir = makeTempDir();
  const fakeGrokLog = path.join(pluginDataDir, "fake-grok.log");
  installFakeGrok(binDir);
  initGitRepo(repo);
  run("git", ["remote", "add", "origin", "https://example.invalid/AppelJr/test.git"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "src.js"), "export const value = 1;\n");
  run("git", ["add", "src.js"], { cwd: repo });
  run("git", ["commit", "-m", "init"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "src.js"), "export const value = 2;\\n");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const consent = {
    version: "sovereignty-workspace-consent/1",
    owner: "test-owner",
    workspace_root: fs.realpathSync(repo),
    repository: "https://example.invalid/AppelJr/test.git",
    branch: "main",
    provider: "grok",
    executor: "grok-cli",
    execution_environment: "local-process",
    sandbox: "none",
    operations: ["read", "write"],
    issued_at: new Date(Date.now() - 1000).toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    nonce: crypto.randomBytes(16).toString("hex")
  };
  consent.signature = crypto.sign(null, Buffer.from(canonical(consent)), privateKey).toString("base64");
  fs.mkdirSync(path.join(repo, ".grok-build"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".grok-build", "owner-consent.json"), JSON.stringify(consent, null, 2));
  return { repo, binDir, pluginDataDir, fakeGrokLog, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) };
}

// Regression tests for https://github.com/xai-org/grok-build-plugin-cc/issues/5
//
// Headless runs (review, and `run` without --write) have no user who can
// click Approve, so passing --permission-mode plan with no auto-approve
// left every tool call with nobody able to approve it. The sandbox
// (--sandbox read-only) is the real safety boundary for these paths, so
// auto-approve is safe to combine with it.

test("missing owner consent denies provider launch", () => {
  const { repo, binDir, pluginDataDir, fakeGrokLog } = setupRepo();
  fs.rmSync(path.join(repo, ".grok-build", "owner-consent.json"));
  const result = run("node", [SCRIPT, "run", "must not launch"], {
    cwd: repo,
    env: pluginDataEnv(pluginDataDir, binDir, { FAKE_GROK_LOG: fakeGrokLog })
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /OWNER_CONSENT_DENIED/);
  assert.equal(fs.existsSync(fakeGrokLog), false, "provider must not be started");
});

test("review passes --always-approve alongside --sandbox read-only", () => {
  const { repo, binDir, pluginDataDir, fakeGrokLog, publicKeyPem } = setupRepo();

  const result = run("node", [SCRIPT, "review"], {
    cwd: repo,
    env: pluginDataEnv(pluginDataDir, binDir, { FAKE_GROK_LOG: fakeGrokLog, GROK_OWNER_CONSENT_PUBLIC_KEY: publicKeyPem, SOVEREIGN_EXECUTION_ENVIRONMENT: "local-process", SOVEREIGN_SANDBOX: "none" })
  });

  assert.equal(result.status, 0, result.stderr);
  const argv = lastFakeGrokArgv(fakeGrokLog);
  assert.ok(argv.includes("--always-approve"), argv.join(" "));
  assert.ok(argv.includes("--sandbox"), argv.join(" "));
  assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
});

test("run without --write passes --always-approve alongside --sandbox read-only", () => {
  const { repo, binDir, pluginDataDir, fakeGrokLog, publicKeyPem } = setupRepo();

  const result = run("node", [SCRIPT, "run", "check auth preflight"], {
    cwd: repo,
    env: pluginDataEnv(pluginDataDir, binDir, { FAKE_GROK_LOG: fakeGrokLog, GROK_OWNER_CONSENT_PUBLIC_KEY: publicKeyPem, SOVEREIGN_EXECUTION_ENVIRONMENT: "local-process", SOVEREIGN_SANDBOX: "none" })
  });

  assert.equal(result.status, 0, result.stderr);
  const argv = lastFakeGrokArgv(fakeGrokLog);
  assert.ok(argv.includes("--always-approve"), argv.join(" "));
  assert.ok(argv.includes("--sandbox"), argv.join(" "));
  assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
});

test("run with --write passes --always-approve without a sandbox flag", () => {
  const { repo, binDir, pluginDataDir, fakeGrokLog, publicKeyPem } = setupRepo();

  const result = run("node", [SCRIPT, "run", "--write", "make the change"], {
    cwd: repo,
    env: pluginDataEnv(pluginDataDir, binDir, { FAKE_GROK_LOG: fakeGrokLog, GROK_OWNER_CONSENT_PUBLIC_KEY: publicKeyPem, SOVEREIGN_EXECUTION_ENVIRONMENT: "local-process", SOVEREIGN_SANDBOX: "none" })
  });

  assert.equal(result.status, 0, result.stderr);
  const argv = lastFakeGrokArgv(fakeGrokLog);
  assert.ok(argv.includes("--always-approve"), argv.join(" "));
  assert.ok(!argv.includes("--sandbox"), argv.join(" "));
});
