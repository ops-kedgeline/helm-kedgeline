# Helm spec sheet

The current state of the system on one page. **Update it with every major change**, in the same piece of work. `tests/test_spec.py` fails when the tables marked *checked* no longer match the code.

- **Last updated:** 2026-12-23
- **Stage:** version 1 core, running on this PC in the emulator. Not deployed. No glasses yet.

## What it is

Helm puts your agents on your smart glasses. Agents and other services send short cards and questions. A gate decides which ones may light up the glasses. The wearer reads, answers with one button, or asks what is new. Everything can also be seen and answered on the web.

First principle: **use as little of the glasses' battery as possible** ([battery-rules.md](battery-rules.md)).

## Architecture

```
 your agents ---- MCP tools ----+
 (Claude, others)    /mcp       |
                                v
 services ------- webhooks --> SERVER --------- Postgres
 (GitHub, n8n)    /hooks      gate, cards       (Neon; embedded on this PC)
                                ^   ^
 you ---- WEB APP --------------+   |  long poll and events
          (Vercel)                  v
                                  BRIDGE ------ Bluetooth ------ GLASSES
                                  (this PC now, (emulator now)   (one Lua script)
                                   iPhone later)
```

## Parts (checked)

| Folder | What it does | Built with | Will run on | State |
|---|---|---|---|---|
| `server/` | HTTP API, gate, webhooks, storage | TypeScript, Node 24, Hono, Postgres | Railway | Works locally |
| `mcp/` | Four agent tools, inside the server or on their own | TypeScript, MCP SDK | Railway, with the server | Works locally |
| `web/` | Inbox, card studio, gate, webhooks | React, Vite | Vercel | Works locally |
| `bridge/` | Carries cards and answers between server and glasses | Python | This PC, later replaced by an iPhone app | Emulator only |
| `device/` | The script on the glasses | Lua | Halo glasses | Emulator only |
| `agents/` | A small agent loop, and a test of how well models use the glasses | TypeScript, any OpenAI-style model | This PC | Works with a scripted model, no real one yet |
| `shared/` | Types, text wrapping, font, fixtures | TypeScript, JSON | Used by the others | Done |
| `tests/` | Glasses, bridge, full loop, network fault, battery and spec tests | Python, pytest | This PC | Done |

Routes, card states and Bluetooth messages are in [contract.md](contract.md), which is checked too.

## Addresses

| Address | What | State |
|---|---|---|
| `helm.kedgeline.com` | The web app, on Vercel | Chosen, not set up. No DNS record yet |
| [ops-kedgeline/helm-kedgeline](https://github.com/ops-kedgeline/helm-kedgeline) | The code, on GitHub | Public. Never commit a real token |
| `helm-api.kedgeline.com` | The server on Railway: API, webhooks and `/mcp` | Suggested, not decided |

kedgeline.com itself is a separate site on Vercel, with its DNS at Cloudflare. Setup steps: [web/README.md](../web/README.md) and [server/README.md](../server/README.md).

## Features

| Feature | State |
|---|---|
| Agent inbox (A1): questions with 2 or 3 options, optional confirm | Built |
| Glasses as agent tools (A2) | Built, except taking photos and listening |
| Interruption gate (A5): rules, quiet hours, hourly cap, duplicates | Built with fixed rules, no AI scoring |
| Card studio (D1): exact preview and light score | Built, without live data |
| Situation report (D4): press while dark | Built as a list of waiting cards, not written by an agent |
| Universal webhook (E2) | Built |
| Hold that thought (C1) | Next. Needs a speech-to-text service |
| Look and ask, look and do (B1, B2) | Later. Need a vision model |

All 25 ideas: [feature-ideas.md](feature-ideas.md).

## Agent tools (checked)

| Tool | Does |
|---|---|
| `show_card` | Shows information |
| `ask_user` | Asks, waits up to 45 seconds by default, returns the choice or "not answered yet" |
| `check_answer` | Looks up an earlier question |
| `glasses_status` | Battery, last seen, open questions |

## Numbers on the glasses (checked)

| Name | Value | Meaning |
|---|---|---|
| `CARD_S` | 4 | Seconds a card stays lit |
| `ASK_S` | 8 | Seconds a question waits for a press |
| `GLANCE_S` | 3 | Seconds to wait in the dark for news |
| `CHECK_S` | 0 | Seconds between checks for iPhone notifications, 0 = off |
| `BRIGHTNESS` | 25 | Percent |
| `INTERVAL_MS` | 120 | Bluetooth check-in interval we ask for while idle |

Light limit: 2% of an all-white screen for a card. Normal cards use 0.6% to 1%. Only extreme text, such as four lines of `@`, goes over. The studio warns about it.

## Data

Four Postgres tables: `cards`, `hooks`, `device_events` (so retries do nothing) and `state` (gate settings, battery, last seen). The schema is created when the server starts. **There is no migration tool yet**, so changing a column after the first deploy needs one.

## Security

- Two secret tokens: one for agents and the web app, one for the bridge. Neither opens the other's routes.
- Webhook addresses hold their own secret, stored only as a hash. Webhooks can show information but never ask.
- The web app keeps the token in the browser's storage on the device where it was entered.
- Built for one user. There are no accounts.

## Settings (checked)

| Variable | Where | Meaning |
|---|---|---|
| `API_TOKEN`, `DEVICE_TOKEN` | server | The two secrets. Required, and must differ |
| `DATABASE_URL` | server | Neon. Without it, an embedded database in `server/.data` |
| `WEB_ORIGINS` | server | Web addresses that may call the API |
| `PORT` | server | Default 8787 |
| `HELM_DEV` | server | `1` = fixed test tokens, this PC only |
| `HELM_DATA_DIR` | server | Another folder for the embedded database |
| `HELM_API_URL`, `HELM_DEVICE_TOKEN` | bridge | Where the server is, and its device token |
| `HELM_API_URL`, `HELM_API_TOKEN` | mcp, when run on its own | The same for an agent |
| `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY` | agents | Keys for the models under test, kept in `agents/.env` |
| `MODEL_URL`, `MODEL_NAME`, `MODEL_KEY` | agents | Any other model |
| `THINKING` | agents | `1` = let DeepSeek think first. Slower and dearer |

## Decisions

| Date | Decision | Why |
|---|---|---|
| 2026-12-23 | Battery first | The user's core principle |
| 2026-12-23 | Vercel, Neon, Railway | The user's choice of stack |
| 2026-12-23 | Glasses draw text and report presses, nothing more | Thinking on the server costs no battery |
| 2026-12-23 | Only a long press answers | A stray tap must never approve anything |
| 2026-12-23 | Most cards wait for the button; questions and urgent cards light up | Not lighting up is the cheapest option |
| 2026-12-23 | Contract first, in its own file | Parts can be built and tested apart |
| 2026-12-23 | One server instance | Waiting requests are woken from memory |
| 2026-12-23 | A made-up day has battery limits that tests enforce | "Lowest charge" becomes numbers that can't get worse unnoticed |
| 2026-12-23 | Our own small agent loop, no framework | 64 lines do what we need. Comparison: [agents.md](agents.md) |
| 2026-12-23 | Named Helm, at `helm.kedgeline.com` | The user's choice, to go with their nautical site Kedge Line. "Halo" now means only the glasses |
| 2026-12-23 | iPhone app later | The user wants the feature set first. Plan: [iphone-relay.md](iphone-relay.md) |

## Open points

- The server's address. Webhook links and agents will point at it, so it should be settled before the first deploy.
- Nothing has run on real glasses, Railway, Neon or Vercel. The Docker image has never been built.
- The bridge's waiting requests probably keep Railway awake.
- Which model runs the agents is open until one is tested with a real key.
- A restart of the bridge has a 1 in 255 chance of hiding one card.
- If every receipt from the glasses is lost and another card comes first, an info card can be shown twice. Questions are not affected.
- More: [limits.md](limits.md). What to test next: [testing.md](testing.md).

## Changes

| Date | Change |
|---|---|
| 2026-12-23 | The code is on GitHub |
| 2026-12-23 | Agent tools allow for small differences between clocks. Before, a wait could run a second too long and a time could read a minute short |
| 2026-12-23 | Renamed from Halo to Helm: settings start with `HELM_`, packages and the MCP server are called helm. The project folder is still `Halo` |
| 2026-12-23 | Random sequences, a simulated battery day, network faults and agent behaviour tests. New `agents/` folder |
| 2026-12-23 | Bridge fix: an answer is kept even when all receipts from the glasses were lost. Before, it was thrown away and the question shown again |
| 2026-12-23 | Version 1 core: server, agent tools, web app, bridge, glasses script, full-loop test |
