# Helm server

Collects cards and questions, decides which ones light up the glasses, and hands them to the bridge. What it does, route by route: [docs/contract.md](../docs/contract.md).

## Run

Needs Node 24. Without `DATABASE_URL`, everything is stored in `server/.data`.

    npm install
    npm install --prefix ../mcp
    npm run dev

`npm run dev` sets `HELM_DEV=1`: it listens on this computer only, and the tokens are `dev-api` and `dev-device`.

    curl http://127.0.0.1:8787/v1/asks -H "Authorization: Bearer dev-api" -H "Content-Type: application/json" -d '{"question":"Ship it?","options":["Yes","No"],"source":"me"}'

For real tokens, copy `.env.example` to `.env`, fill it in, and run `node --env-file=.env src/index.ts`.

## Test

    npm test
    npm run typecheck

Tests use PGlite in memory. To run them on a real Postgres, set `TEST_DATABASE_URL`; each test file makes its own schema and removes it afterwards.

## Deploy to Fly.io

Steps: [docs/deploy.md](../docs/deploy.md). [fly.toml](../fly.toml) holds the build, health check, and machine settings.

Run **one machine only**, so deploy with `fly deploy --ha=false`. Long polls are woken from memory, so a second one would miss changes.

An idle `next` poll does not touch the database, so Neon can sleep. The machine itself runs until the web app's button turns it off, or for `HELM_IDLE_OFF_MIN` minutes after someone last did something in the web app.

## Code

| File | What it holds |
|---|---|
| `src/index.ts` | Starts the server and mounts the agent tools from `../mcp` at `/mcp` |
| `src/app.ts` | Routes |
| `src/store.ts` | Everything that reads or changes cards, one at a time under one lock |
| `src/idle.ts` | Turns the server off when the web app is not used |
| `src/gate.ts` | The decision: now, hold or drop |
| `src/input.ts` | Checks on what comes in |
