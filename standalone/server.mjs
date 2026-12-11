import { createServer } from "node:http";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(__dirname, "public");
const DATA = join(__dirname, "data");
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "127.0.0.1";
const RATE = new Map();

function loadBots() {
  const raw = JSON.parse(readFileSync(join(PUBLIC, "bots.json"), "utf8"));
  return raw;
}

function loadState() {
  try {
    if (existsSync(join(DATA, "state.json"))) {
      return JSON.parse(readFileSync(join(DATA, "state.json"), "utf8"));
    }
  } catch {}
  return { runs: {}, memory: [], schedules: [], deals: [], consent: [] };
}

function saveState(state) {
  try {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(join(DATA, "state.json"), JSON.stringify(state, null, 2));
  } catch {}
}

const bots = loadBots();
let state = loadState();

const DOCS = [
  { id: "roadmap", title: "Command Center roadmap", text: "Phase 0 foundation. Phase 1 Buddy and vibe. Phase 2 needs keys. Phase 3 memory, RAG, scheduler, status. Phase 4 consent, terms, rate limits. No AGI claims. No guaranteed revenue." },
  { id: "buddy", title: "Buddy routing rule", text: "One Buddy runtime. Buddy routes to DealAnalyzer, BuildBot, ContentBot, or a fleet bot by keyword. Do not fork a second OS." },
  { id: "fleet", title: "Fleet source", text: "Bot catalog is indexed from DreamCo-Technologies/Dreamcobots bots folder markdown cards. Running a bot records a heartbeat. It does not execute remote Python." },
  { id: "deployment", title: "Deployment status", text: "This Command Center is a local prototype. No external production deployment is verified. GitHub Pages publishing is disabled. Do not claim a live Buddy connection." }
];

function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function rateOk(ip) {
  const now = Date.now();
  const hits = (RATE.get(ip) || []).filter((t) => now - t < 60000);
  if (hits.length >= 30) return false;
  hits.push(now);
  RATE.set(ip, hits);
  return true;
}

function routeBot(message) {
  const lower = message.toLowerCase();
  const specialists = [
    { slug: "dealanalyzer", keys: ["deal", "score", "risk", "lead", "opportunity"] },
    { slug: "buildbot", keys: ["build", "deploy", "github", "typescript", "ci", "vite"] },
    { slug: "contentbot", keys: ["post", "content", "script", "offer", "email", "launch"] }
  ];
  for (const s of specialists) {
    if (s.keys.some((k) => lower.includes(k))) {
      return bots.find((b) => b.slug === s.slug) || { slug: s.slug, name: s.slug };
    }
  }
  let best = null;
  let score = 0;
  for (const bot of bots) {
    let s = 0;
    if (lower.includes(bot.slug)) s += 4;
    if (lower.includes(bot.name.toLowerCase())) s += 3;
    for (const part of bot.slug.split("-")) {
      if (part.length > 3 && lower.includes(part)) s += 1;
    }
    if (s > score) {
      score = s;
      best = bot;
    }
  }
  return score > 0 ? best : bots.find((b) => b.slug === "buddyai");
}

function scoreDeal(input) {
  const upside = Number(input.upside || 0);
  const risk = Number(input.risk || 0);
  const urgency = Number(input.urgency || 0);
  const fit = Number(input.fit || 0);
  const score = Math.max(0, Math.min(100, Math.round(upside * 0.35 + (100 - risk) * 0.3 + urgency * 0.15 + fit * 0.2)));
  const flags = [];
  if (risk >= 70) flags.push("High risk");
  if (fit < 40) flags.push("Weak fit");
  if (upside < 40) flags.push("Low upside");
  if (!input.owner) flags.push("No owner assigned");
  const next = score >= 70 ? "Pursue this week. Assign an owner and a first outreach." : score >= 45 ? "Collect the missing fields before committing." : "Park it. Do not spend time until upside or fit improves.";
  return { score, flags, next, weights: { upside: 0.35, risk: 0.3, urgency: 0.15, fit: 0.2 } };
}

function rag(query) {
  const q = query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  return DOCS.map((d) => {
    const hay = (d.title + " " + d.text).toLowerCase();
    const hits = q.filter((w) => hay.includes(w)).length;
    return { ...d, hits };
  }).filter((d) => d.hits > 0).sort((a, b) => b.hits - a.hits);
}

function vibeBuild(mode, prompt) {
  const safe = String(prompt || "DreamCo demo").slice(0, 200);
  if (mode === "game") {
    return `<!doctype html><title>${safe}</title><body style="font-family:sans-serif;background:#07080c;color:#fff;padding:24px"><h1>${safe}</h1><p>Score: <span id="s">0</span></p><button onclick="document.getElementById('s').textContent=Number(document.getElementById('s').textContent)+1">Score</button></body>`;
  }
  if (mode === "lesson") {
    return `<!doctype html><title>Lesson</title><body style="font-family:sans-serif;background:#111;color:#fff;padding:24px"><h1>Lesson: ${safe}</h1><ol><li>Read the idea.</li><li>Try one example.</li><li>Explain it back.</li></ol></body>`;
  }
  if (mode === "simulation") {
    return `<!doctype html><title>Sim</title><body style="font-family:sans-serif;background:#111;color:#fff;padding:24px"><h1>${safe}</h1><label>Value <input id="v" type="range" min="0" max="100" value="40"></label><p id="o"></p><script>const i=document.getElementById('v'),o=document.getElementById('o');const r=()=>o.textContent='Output '+(i.value*1.8).toFixed(1);i.oninput=r;r()</script></body>`;
  }
  return `// ${safe}\nexport function run(input) {\n  return { ok: true, input, note: "Generated by DreamCo Vibe without Replit." };\n}\n`;
}

async function handle(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const path = url.pathname;
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  const ip = req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "local";
  let body = {};
  if (req.method === "POST") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { body = {}; }
  }

  if (path === "/api/health") return json(res, 200, { status: "ok", replit: false, bots: bots.length });
  if (path === "/api/bots") {
    const q = (url.searchParams.get("q") || "").toLowerCase();
    const list = q ? bots.filter((b) => `${b.slug} ${b.name} ${b.category}`.toLowerCase().includes(q)) : bots;
    return json(res, 200, { total: list.length, bots: list.slice(0, 200) });
  }
  if (path.startsWith("/api/bots/") && req.method === "GET") {
    const slug = decodeURIComponent(path.split("/")[3] || "");
    const bot = bots.find((b) => b.slug === slug);
    if (!bot) return json(res, 404, { error: "bot not found" });
    return json(res, 200, { ...bot, runs: state.runs[slug] || 0 });
  }
  if (path.startsWith("/api/bots/") && path.endsWith("/run") && req.method === "POST") {
    const slug = decodeURIComponent(path.split("/")[3] || "");
    const bot = bots.find((b) => b.slug === slug);
    if (!bot) return json(res, 404, { error: "bot not found" });
    state.runs[slug] = (state.runs[slug] || 0) + 1;
    bot.invocations = state.runs[slug];
    bot.lastRun = new Date().toISOString();
    saveState(state);
    return json(res, 200, { slug, status: "heartbeat", invocations: bot.invocations, note: "Recorded. Python was not executed." });
  }
  if (path === "/api/buddy/chat" && req.method === "POST") {
    if (!rateOk(String(ip))) return json(res, 429, { error: "rate limit" });
    const message = String(body.message || "").slice(0, 2000);
    if (!message) return json(res, 400, { error: "message required" });
    const target = routeBot(message);
    const docs = rag(message);
    state.memory.push({ at: new Date().toISOString(), message, routedTo: target.slug });
    state.memory = state.memory.slice(-200);
    saveState(state);
    return json(res, 200, {
      reply: `Matched ${target.name}. Mission: ${target.mission || target.category + " bot"}. Handoff: next_owner=${target.slug}.`,
      routedTo: target,
      context: docs,
      engine: "local-router",
      external_teacher_connected: false
    });
  }
  if (path === "/api/capabilities") {
    return json(res, 200, {
      totals: { live: 0, localOnly: 8, needsKey: 6, planned: 0 },
      capabilities: [
        { id: "chat", status: "local_only", name: "Local keyword router" },
        { id: "bots", status: "local_only", name: "Local bot catalog and heartbeat (no remote execution)" },
        { id: "deals", status: "local_only", name: "Local deal scoring" },
        { id: "memory", status: "local_only", name: "Local JSON session memory (not durable)" },
        { id: "rag", status: "local_only", name: "Local static-document search" },
        { id: "schedule", status: "local_only", name: "Local schedule records (no worker)" },
        { id: "vibe", status: "local_only", name: "Local template generator" },
        { id: "legal", status: "local_only", name: "Local terms, privacy, and consent records" },
        { id: "voice", status: "needs_key", name: "Voice", requiredEnv: ["ELEVENLABS_API_KEY"] },
        { id: "video", status: "needs_key", name: "Video", requiredEnv: ["RUNWAY_API_KEY"] },
        { id: "sms", status: "needs_key", name: "SMS", requiredEnv: ["TWILIO_ACCOUNT_SID"] },
        { id: "email", status: "needs_key", name: "Email", requiredEnv: ["RESEND_API_KEY"] },
        { id: "image", status: "needs_key", name: "Image gen", requiredEnv: ["OPENAI_API_KEY"] },
        { id: "stripe", status: "needs_key", name: "Stripe", requiredEnv: ["STRIPE_WEBHOOK_SECRET"] }
      ]
    });
  }
  if (path === "/api/deals/score" && req.method === "POST") {
    const result = scoreDeal(body);
    state.deals.push({ at: new Date().toISOString(), input: body, result });
    saveState(state);
    return json(res, 200, result);
  }
  if (path === "/api/memory" && req.method === "GET") return json(res, 200, { memory: state.memory.slice(-50) });
  if (path === "/api/memory" && req.method === "POST") {
    state.memory.push({ at: new Date().toISOString(), message: String(body.text || ""), routedTo: "manual" });
    saveState(state);
    return json(res, 200, { ok: true });
  }
  if (path === "/api/rag/search" && req.method === "POST") return json(res, 200, { hits: rag(String(body.query || "")) });
  if (path === "/api/schedule" && req.method === "GET") return json(res, 200, { schedules: state.schedules });
  if (path === "/api/schedule" && req.method === "POST") {
    const item = { id: Date.now().toString(), slug: body.slug, everyMinutes: Number(body.everyMinutes || 60), enabled: true };
    state.schedules.push(item);
    saveState(state);
    return json(res, 200, item);
  }
  if (path === "/api/vibe/build" && req.method === "POST") {
    return json(res, 200, { mode: body.mode || "code", artifact: vibeBuild(body.mode || "code", body.prompt) });
  }
  if (path === "/api/export/investor") {
    return json(res, 200, {
      generatedAt: new Date().toISOString(),
      botsCataloged: bots.length,
      runs: state.runs,
      dealsScored: state.deals.length,
      memoryItems: state.memory.length,
      revenue: "not connected",
      note: "No revenue is invented. Stripe is needs_key."
    });
  }
  if (path === "/api/legal/terms") return json(res, 200, { title: "Terms", text: "DreamCo Command Center is an operator tool. Bots do not take money, outreach, or account actions without approval. No guaranteed income." });
  if (path === "/api/legal/privacy") return json(res, 200, { title: "Privacy", text: "Memory stays in this app's local state file or the browser. Export or delete it from the Memory page. No Replit account is required." });
  if (path === "/api/consent" && req.method === "POST") {
    state.consent.push({ at: new Date().toISOString(), ...body });
    saveState(state);
    return json(res, 200, { ok: true });
  }

  const filePath = path === "/" ? join(PUBLIC, "index.html") : join(PUBLIC, path.replace(/^\/+/, ""));
  if (existsSync(filePath) && !filePath.includes("..")) {
    const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
    res.statusCode = 200;
    res.setHeader("Content-Type", types[extname(filePath)] || "text/plain");
    res.end(readFileSync(filePath));
    return;
  }
  json(res, 404, { error: "not found" });
}

export default function vercelHandler(req, res) {
  return handle(req, res);
}

if (process.argv[1] && process.argv[1].endsWith("server.mjs")) {
  createServer((req, res) => handle(req, res)).listen(PORT, HOST, () => {
    console.log(`DreamCo Command Center on http://localhost:${PORT}`);
  });
}
