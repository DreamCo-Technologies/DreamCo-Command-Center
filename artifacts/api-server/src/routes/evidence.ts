import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Router, type IRouter } from "express";

const router: IRouter = Router();
const DOMAINS = [
  "benchmarks_and_training",
  "specialist_runtime",
  "live_data_connections",
  "operational_receipts",
] as const;
type Domain = (typeof DOMAINS)[number];
const REQUIRED_ARTIFACTS: Record<Domain, string[]> = {
  benchmarks_and_training: ["training_metrics.json", "weights.safetensors", "tokenizer.json", "holdout_eval.json"],
  specialist_runtime: ["sandbox_execution.json", "memory_profile.json", "unit_test_report.xml"],
  live_data_connections: ["connector_health.json", "auth_scope_audit.json", "freshness_watermark.json"],
  operational_receipts: ["deployment_manifest.json", "rollback_drill.json", "sbom.cyclonedx.json"],
};
type JsonObject = Record<string, unknown>;
type DomainState = { verified: boolean; reason?: string; artifactCount?: number; timestampUtc?: string };

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => sameJson(value, right[index]));
  }
  if (typeof left === "object" && typeof right === "object") {
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    return aKeys.length === bKeys.length && aKeys.every((key, index) =>
      key === bKeys[index] && sameJson(a[key], b[key]));
  }
  return false;
}
function signatureMatches(payload: JsonObject, signedPayload: unknown, signature: unknown, key: string): boolean {
  if (typeof signedPayload !== "string" || !signature || typeof signature !== "object") return false;
  let decoded: unknown;
  try { decoded = JSON.parse(signedPayload); } catch { return false; }
  if (!sameJson(payload, decoded)) return false;
  const value = signature as Record<string, unknown>;
  if (value.algorithm !== "HMAC-SHA256" || typeof value.value !== "string" || !/^[0-9a-f]{64}$/.test(value.value)) return false;
  const expected = createHmac("sha256", key).update(signedPayload, "utf8").digest();
  const actual = Buffer.from(value.value, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function unsignedPayload(value: JsonObject): JsonObject {
  const { signature: _signature, signed_payload: _signedPayload, ...payload } = value;
  return payload;
}
async function readJson(filePath: string): Promise<JsonObject> {
  const raw = await readFile(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Malformed JSON proof");
  return parsed as JsonObject;
}
function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function blocked(reason: string, domains: Record<string, DomainState> = {}): JsonObject {
  return {
    production_ready: false,
    gate_status: "blocked",
    reason,
    domains: Object.fromEntries(DOMAINS.map((domain) => [domain, domains[domain] ?? { verified: false, reason: "Evidence unavailable" }])),
  };
}

router.get("/evidence/status", async (_req, res): Promise<void> => {
  const key = process.env.BUDDY_EVIDENCE_SIGNING_KEY;
  const expectedCommit = process.env.BUDDY_COMMIT_SHA ?? "";
  const configuredLedgerDir = process.env.BUDDY_EVIDENCE_LEDGER_DIR ?? process.env.BUDDY_EVIDENCE_DIR;
  const root = path.resolve(process.env.BUDDY_EVIDENCE_ROOT ?? (configuredLedgerDir ? path.dirname(configuredLedgerDir) : "evidence"));
  const ledgerDir = path.resolve(configuredLedgerDir ?? path.join(root, "ledger"));
  const artifactsDir = path.resolve(process.env.BUDDY_EVIDENCE_ARTIFACTS_DIR ?? path.join(root, "artifacts"));
  if (!key || Buffer.byteLength(key, "utf8") < 32) {
    res.json(blocked("Evidence signing key is not configured."));
    return;
  }
  if (!/^[0-9a-f]{40}$/.test(expectedCommit)) {
    res.json(blocked("Expected full commit SHA is not configured."));
    return;
  }
  const states: Record<string, DomainState> = {};
  try {
    const manifest = await readJson(path.join(root, "manifest.json"));
    if (manifest.schema !== "dreamco.four_domain_manifest.v1" || manifest.commit_sha !== expectedCommit) {
      res.json(blocked("Evidence manifest is stale or malformed.", states));
      return;
    }
    if (!signatureMatches(unsignedPayload(manifest), manifest.signed_payload, manifest.signature, key)) {
      res.json(blocked("Evidence manifest signature is invalid.", states));
      return;
    }
    const receipts = manifest.receipts;
    if (!isRecord(receipts) || Object.keys(receipts).length !== DOMAINS.length || DOMAINS.some((domain) => typeof receipts[domain] !== "string")) {
      res.json(blocked("Evidence manifest does not register exactly four domains.", states));
      return;
    }
    const receiptTtl = Number(process.env.BUDDY_EVIDENCE_RECEIPT_TTL_SECONDS ?? 86400);
    if (!Number.isFinite(receiptTtl) || receiptTtl <= 0) throw new Error("Evidence receipt TTL configuration is invalid.");
    for (const domain of DOMAINS) {
      const receiptRaw = await readFile(path.join(ledgerDir, domain + "_receipt.json"));
      if (sha256(receiptRaw) !== receipts[domain]) throw new Error(domain + ": receipt digest mismatch");
      const receipt: JsonObject = JSON.parse(receiptRaw.toString("utf8"));
      if (receipt.schema !== "dreamco.four_domain_receipt.v1" || receipt.domain !== domain || receipt.commit_sha !== expectedCommit) {
        throw new Error(domain + ": receipt identity or commit mismatch");
      }
      if (!signatureMatches(unsignedPayload(receipt), receipt.signed_payload, receipt.signature, key)) throw new Error(domain + ": receipt signature mismatch");
      if (typeof receipt.timestamp_utc !== "string") throw new Error(domain + ": receipt timestamp missing");
      const timestamp = Date.parse(receipt.timestamp_utc);
      const age = (Date.now() - timestamp) / 1000;
      if (!Number.isFinite(timestamp) || age < -60 || age > receiptTtl) throw new Error(domain + ": receipt expired or timestamp invalid");
      const hashes = receipt.artifact_hashes;
      if (!isRecord(hashes) || Object.keys(hashes).length !== REQUIRED_ARTIFACTS[domain].length) {
        throw new Error(domain + ": artifact inventory incomplete");
      }
      for (const name of REQUIRED_ARTIFACTS[domain]) {
        const digest = hashes[name];
        if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest) || path.basename(name) !== name) {
          throw new Error(domain + ": invalid artifact digest for " + name);
        }
        const artifact = await readFile(path.join(artifactsDir, name));
        if (sha256(artifact) !== digest) throw new Error(domain + ": artifact hash mismatch for " + name);
      }
      states[domain] = { verified: true, artifactCount: REQUIRED_ARTIFACTS[domain].length, timestampUtc: receipt.timestamp_utc };
    }
    res.json({ production_ready: true, gate_status: "verified", commit_sha: expectedCommit, domains: states });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Evidence verification failed.";
    res.json(blocked(reason, states));
  }
});
export default router;
