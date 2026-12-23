# Halo feature ideas

> **Battery comes first.** Check every idea against [battery-rules.md](battery-rules.md). The iPhone plan is in [iphone-relay.md](iphone-relay.md), and open limits are in [limits.md](limits.md).

Brainstorm, 2026-12-23. Nothing here is decided.

**Stack:** web front end on Vercel, Neon Postgres, Railway container backend that runs during active hours. Local first, GitHub later. Own agents plug in.

## What people are building

The best public catalogue is [awesome-even-realities-g2](https://github.com/pangoleen/awesome-even-realities-g2), about 550 entries for a rival pair of display glasses. By category:

| Category | Entries | Typical examples |
|---|---|---|
| Productivity | 114 | Dashboards, notes, Obsidian, timers, weather |
| AI and agents | 83 | Voice assistants, memory, conversation coaching |
| Games and learning | 67 | Chess, flashcards |
| Coding agents and terminals | 53 | Watching and approving Claude Code or Codex |
| Navigation and transit | 50 | Turn-by-turn, live arrivals |
| Voice and speech-to-text | 37 | Captions, translation |
| Media | 30 | Lyrics, now playing |
| Messaging and news | 29 | Telegram, Matrix, RSS |
| Reading | 28 | EPUB, web pages |
| Fitness and health | 26 | Workouts, glucose |
| Smart home and car | 13 | Home Assistant, Tesla |
| Finance | 13 | Tickers, watchlists |

This counts projects, not users. Those glasses have no camera or speaker, so camera and spoken-reply ideas are under-represented. They come instead from Meta Ray-Ban projects and the small set built for Halo.

## Ideas

**Fit** is a judgement about Halo's hardware and this stack: High, Medium or Low. Ideas marked *new* are ours, not copied from a project we found.

### A. Agent layer

| # | Feature | What it does | Seen in | Fit |
|---|---|---|---|---|
| A1 | **Agent inbox** | Agents post questions and approvals. A small ring appears; you read, choose, confirm. | [agent-hud](https://github.com/RBraga01/agent-hud) (Halo, emulator only), [cc-g2](https://github.com/wmoto-ai/cc-g2), [t3-even](https://github.com/Nsttt/t3-even) | High |
| A2 | **Glasses as agent tools** | An MCP server with tools like `show_card`, `ask_user`, `take_photo` and `listen`, so any agent can use the glasses. | [bl-halo-mcp](https://github.com/sandraschi/bl-halo-mcp) | High |
| A3 | **Talk to any agent** | Press, speak, and the reply streams to the lens or speaker. A router picks the agent. | [camel-ai/halo](https://github.com/camel-ai/halo), [VisionClaw](https://github.com/Intent-Lab/VisionClaw) | High |
| A4 | **Agent run monitor** | Working, waiting, failed and done counts, with the latest line from each agent. | [hermes-g2-hud](https://github.com/zd87pl/hermes-g2-hud) | High |
| A5 | **Interruption gate** *new* | One agent scores every incoming alert and decides: interrupt, hold for the next glance, or drop. | Related: [QuietFrame](https://github.com/DresdenGman/QuietFrame) | High |

### B. Camera

| # | Feature | What it does | Seen in | Fit |
|---|---|---|---|---|
| B1 | **Look and ask** | Photo plus a question, answer on the lens. | [frame-ask](https://github.com/giulioco/frame-ask), [HALOJPT](https://github.com/t1c1/HALOJPT) | High |
| B2 | **Look and do** *new* | The photo becomes an action: receipt to expense, poster to calendar, whiteboard to tasks, empty box to shopping list. | | High |
| B3 | **Step-by-step coach** | Shows one step, takes a photo, checks it, moves on. | [clutch](https://github.com/Brandi-Kinard/clutch) | Medium |
| B4 | **Where did I leave it** | Snap or say where something is; ask later. | [dreamlayer](https://github.com/LetsGetToWorkBro/dreamlayer) (Halo) | Medium |
| B5 | **Translate signs and menus** | Photo to translated text. | HALOJPT | Medium |

### C. Voice and memory

| # | Feature | What it does | Seen in | Fit |
|---|---|---|---|---|
| C1 | **Hold that thought** | One press records a thought, then files it as a note, task or reminder. | dreamlayer, [g2sidian](https://github.com/liyiyuian/g2sidian) | High |
| C2 | **Live captions and translation** | Speech to text on the lens. | [hermes-halo-companion](https://github.com/LNDCAI001/hermes-halo-companion) (Halo emulator), [MentraOS](https://github.com/Mentra-Community/MentraOS) | Medium |
| C3 | **Conversation to tasks** | Listens to a consented conversation and files the tasks. | [Conxi-glasses](https://github.com/millia-labs/Conxi-glasses) (Halo, hotel front desk) | Medium |
| C4 | **Promise tracker** | Keeps commitments you made and resurfaces them before they are due. | dreamlayer | Medium |
| C5 | **Teleprompter** | Script that scrolls with your voice. | MentraOS | Medium |

### D. Glanceable display

| # | Feature | What it does | Seen in | Fit |
|---|---|---|---|---|
| D1 | **Card studio** | Design round cards in the web app, bind them to live data, preview, push. | Related: dreamlayer's Lens Builder | High |
| D2 | **Rim gauge** *new* | Uses the edge of the round display as a progress ring: builds, timers, meetings, battery. | | High |
| D3 | **Next-up card** | Next event, who it's with, one line of context. | [Pulse](https://github.com/tntpsu/Pulse), [fahrplan](https://github.com/meyskens/fahrplan) | High |
| D4 | **Situation report** *new* | One gesture asks your agents "what changed since I last looked?" and shows three lines. | | High |
| D5 | **Workout or run stats** | Pace, heart rate, next turn. | [garmin-halo](https://github.com/JuanMaPerals/garmin-halo) (Halo) | Low from a browser |

### E. General automation

| # | Feature | What it does | Seen in | Fit |
|---|---|---|---|---|
| E1 | **Rule builder** | When (webhook, schedule, button, tap, photo, phrase) → do (agent, API) → show. | Noa mini-apps, though its editor has no branches or loops | High |
| E2 | **Universal webhook** | Any service posts JSON to a URL and it becomes a card. Covers n8n, Zapier, GitHub, Stripe. | Noa mini-apps | High |
| E3 | **Button macros** | Single, double and long press plus taps, mapped per mode. | [g2_macrodroid](https://github.com/gpsnmeajp/g2_macrodroid) | High |
| E4 | **Smart home** | Home Assistant scenes and status. | [even-home-assistant](https://github.com/maik353-debug/even-home-assistant) | High |
| E5 | **Head gestures** | Nod for yes, shake for no, tilt to scroll. | [glaz](https://github.com/antono/glaz) uses tilt | Medium, needs tuning on real glasses |

### Integrations by value for effort

1. **Webhooks and MCP.** Two interfaces that cover most other services.
2. **Calendar, email and tasks.** They feed D3, D4, C1 and C4.
3. **GitHub and coding agents.** They feed A1 and A4.
4. **Home Assistant.** One integration reaches many devices.
5. **Slack or Telegram.** Useful as a fallback when the glasses are off.

### Left out on purpose

Identifying strangers by face, and covert help in exams or card games. Any always-listening feature needs a visible off switch and the consent of the people being recorded.

## Suggested order

| Step | Build | Why |
|---|---|---|
| 1 | **Device console:** connect, status, send text, take photo, record, view logs, in-page round preview | Everything else is tested through it |
| 2 | **Cards and webhook** (D1 in simple form, E2) | Smallest useful loop from the cloud to the lens |
| 3 | **Agent inbox and MCP tools** (A1, A2) | Your own agents plug in here |
| 4 | **Ask by voice or photo** (A3, B1) | Adds microphone, camera and speaker |
| 5 | **Rules, look-and-do, interruption gate** (E1, B2, A5) | Built from the pieces above |

## Architecture constraints

**The browser holds the glasses connection.** Railway can't reach the glasses directly.

- The path is agent → Railway → web page → Bluetooth → glasses. If the page is closed, nothing arrives.
- Web Bluetooth works in Chrome and Edge on desktop and Android. Safari doesn't support it. On an iPhone it needs a third-party browser such as Bluefy, which we haven't tested with Halo.
- We found no reliable source on whether the link survives a locked phone. Test this early.
- Halo accepts one connection at a time, so Noa has to be disconnected first.
- All-day wear probably needs a small phone app later. Keep the message format between the backend and the client independent of the browser, so that app can replace the page.

**Active hours on Railway.**

- [Serverless mode](https://docs.railway.com/deployments/serverless) sleeps a service 5–10 minutes after its last outbound traffic and wakes it on the next request. That first request can be slow or return a 502, so callers must retry.
- Open database pools and live sockets with traffic keep it awake.
- [Cron jobs](https://docs.railway.com/cron-jobs) run in UTC, at least 5 minutes apart, and must exit when done. Use a separate cron service for scheduled work.
- [Neon](https://neon.com/docs/introduction/scale-to-zero) also suspends after 5 idle minutes. Avoid polling the database.
- Outside active hours, store incoming events and deliver them later rather than dropping them.

**Halo's limits.**

- The camera is 640×480, so small print may be unreadable. The SDK changelog measured 42–80 kB/s for photos to phones, so a medium photo (about 25 KB) takes well under a second to transfer. Live video isn't realistic.
- The display is 256×256 and round. Think five short lines, not paragraphs.
- Inputs are button single, double and long press, plus single, double and triple taps.

**Agents that act need a safety rule.** Reading and moving never send anything. Consequential actions get a separate confirm screen, an ID so retries don't repeat them, and a log in Neon. agent-hud's design is a good model.

## Reusable pieces

Check each license before copying code.

- [halo-sim](https://github.com/greensharp-srl/halo-sim): uses a phone's camera, mic and motion sensors to stand in for the glasses, on top of the official emulator
- [glanceable](https://github.com/DryadAI/glanceable): text layout for round displays, in Python. The Web Bluetooth SDK now has its own `CircularTextLayout`.
- [smart-glasses-skills](https://github.com/hinty-eu/smart-glasses-skills): coding-agent skills for building glasses apps

Most of these descriptions come from each project's own README or listing. We haven't run any of them.
