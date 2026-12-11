import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = resolve(ROOT, "standalone");
let child;
let baseUrl;

async function reservePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const port = server.address().port;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

before(async () => {
  const port = await reservePort();
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: APP,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Command Center exited early with code ${child.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error("Command Center did not become healthy within five seconds");
});

after(() => {
  if (child && child.exitCode === null) child.kill("SIGTERM");
});

test("local health endpoint responds with catalog count", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "ok");
  assert.equal(body.replit, false);
  assert.ok(Number.isInteger(body.bots) && body.bots > 0);
});

test("bot catalog endpoint returns a bounded list", async () => {
  const response = await fetch(`${baseUrl}/api/bots`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.total > 0);
  assert.ok(Array.isArray(body.bots));
  assert.ok(body.bots.length <= 200);
});

test("capability catalog does not claim prototype features are live integrations", async () => {
  const response = await fetch(`${baseUrl}/api/capabilities`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.totals.live, 0);
  assert.equal(body.totals.localOnly, 8);
  assert.equal(body.capabilities.filter((item) => item.status === "local_only").length, 8);
  assert.equal(body.capabilities.filter((item) => item.status === "needs_key").length, 6);
});

test("local API does not grant wildcard cross-origin access", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: "https://untrusted.example" },
  });
  assert.notEqual(response.headers.get("access-control-allow-origin"), "*");
});
