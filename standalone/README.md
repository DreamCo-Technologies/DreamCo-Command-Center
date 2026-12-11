# DreamCo Command Center (local prototype)

This is a local prototype for the DreamCo Command Center. It does not use Replit Auth, Replit AI Integrations, or Postgres, and it is not a production-connected Buddy runtime. Do not expose it publicly without authentication, durable storage, and a reviewed deployment configuration.

## Local functions implemented (not production-connected)

- Buddy keyword router with handoff to DealAnalyzer, BuildBot, ContentBot, or a fleet bot
- 1000+ bot catalog indexed from `DreamCo-Technologies/Dreamcobots/bots`
- Bot heartbeat (`POST /api/bots/:slug/run`) — records a run, does not pretend to execute remote Python
- Deal scoring with weights, flags, and next action
- Local memory and doc search
- Scheduler records
- Vibe template builder for code, game, lesson, and simulation
- Capabilities matrix with honest `needs_key` items
- Terms, privacy, and consent record
- Rate limit on Buddy chat
- Investor export that does not invent revenue

## What still needs a key

Voice, video, SMS, email, image generation, and Stripe stay `needs_key`. Adding a key does not make those providers live until the matching client is wired.

## Run

```bash
node server.mjs
```

Open http://localhost:8080

## Deployment status

No external production deployment is verified. GitHub Pages publishing is disabled. The local preview is the only supported run mode in this repository.
