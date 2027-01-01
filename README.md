# Helm

**Your agents, on your glasses.** An AI agent has a question. It lights up on your smart glasses, you pick an answer, and the agent carries on.

<p>
  <img src="web/test/screens/question.svg" width="400" alt="On the glasses: Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it? On the right are Ship it, Wait, Ask later and Next card, and Ship it is selected">
  <img src="web/test/screens/message.svg" width="400" alt="On the glasses: a storm warning of five lines. On the right are who sent it, when, and that it is the first of four">
</p>

Helm is being made for the [Even Realities G2](https://www.evenrealities.com). The app that runs on the glasses comes next. Until then, practice glasses in the web app show what you would see, so you can try all of it without any.

## What it does

- **Agents ask, you answer.** Any agent that speaks MCP, such as Claude, can ask a question with two or three options and wait for your choice. The question is on the left and the options are on the right, so both stay in view. A very long question goes on to a second page.
- **Anything can send a card.** Your own scripts and services can, with one request to the API.
- **It knows when to stay quiet.** Only questions and urgent cards light up the glasses, up to an hourly limit. The rest waits until you look. Nine lines of text fit on the screen at once, and only a longer message comes in pages.
- **It tells the time.** Press Next and a bar lights up at the top: the time, the battery and how many questions and cards are waiting. Keep pressing to go through them one by one.
- **It keeps the half hours.** The same bar also lights up by itself for 5 seconds at every full and half hour. You can switch that off.
- **Three moves run everything.** Next goes on, Choose picks, and Back leaves.
- **The ship's wheel is the menu.** It lights up with the time. Choose opens it: the web search, your to-do list, your calendar and your agents, whichever you have switched on.
- **It looks things up.** Ask anything, and one short answer from the web lights up a moment later. Reply to it to ask on.
- **You can talk back.** Pick your agents from the menu, or press Choose on a card to reply to it. While the glasses listen you type what you would say; the microphone comes later.
- **It keeps your to-dos.** Pick the list from the menu. Next scrolls when it is long. Press Choose there to have your agent add something or cross it off.
- **It knows your day.** Pick the calendar from the menu, and what is left of today lights up, and then tomorrow, from your iCloud calendars. Helm only reads them.
- **It has a small agent of its own.** Give the server a DeepSeek key and it answers short questions and looks after your to-dos, with a daily limit so it stays cheap. Or leave it off and use your own agent.
- **There's a web app too.** It shows what your glasses show, and keeps a captain's log of everything that happens. Answer from any browser, decide who can reach you, and see what hosting costs.
- **It fits on your phone.** Add the web app to your Home Screen and it opens on what the glasses show, with nothing around it. The ship's wheel opens the menu.
- **You decide what's on.** Agents, the web search, the to-do list, the calendar and Helm's own agent each have a switch. With all of them off, Helm is just a clock.
- **You can use it without glasses.** The simulator is the glasses in your browser, with the three buttons that control them. The cards on it are real, and so are your answers.
- **It goes easy on the battery.** The display is dark until there is something to show, and the text is thin green on black.

## How it works

```
agents, webhooks  →  server  →  web app, with practice glasses
                            →  glasses (next)
```

The server collects cards and decides which ones may light up. The practice glasses show them and send your answer back. On the real glasses, a small app will do the same.

Everything that shows up on the glasses is a card: up to nine lines of text on a screen, and next to it either the options or who sent it and when. It stays lit for as long as it takes to read. The to-do list, the calendar, the web search, webhooks and agents are modules that publish cards, and what you choose or say goes back to the one that sent it. A new module is one small class in `server/src/modules/`.

## Try it

You need Node 24.

```sh
for part in server mcp web agents; do npm install --prefix $part; done
```

Then start each of these in its own terminal:

```sh
npm run dev --prefix server
npm run dev --prefix web
```

1. Open http://localhost:5173 and connect to `http://localhost:8787` with the token `dev-api`.
2. Open the **Simulator**, and send the glasses a question as an agent would: the first command under [Send a card yourself](#send-a-card-yourself).
3. Answer it: **Next** goes round the options, **Choose** sends one, and **Back** puts the question off.
4. Once they are dark, press **Next** for the time. Press it again for the first thing that is waiting, and again for the next. The time stays until ten seconds after your last press.
5. While the ship's wheel is lit, press **Choose** for the menu. What you switch on under **Config** is in there: the to-do list, the web search, the calendar and your agents.
6. Pick one that listens, such as **Agents**, and type your message. **Choose** sends it.
7. Read what happened in the **Log**.

<details>
<summary>On Windows (PowerShell)</summary>

```powershell
foreach ($part in 'server','mcp','web','agents') { npm install --prefix $part }

# One terminal each
npm run dev --prefix server
npm run dev --prefix web
```

</details>

## Connect an agent

With the server running, add it to Claude Code:

```sh
claude mcp add --transport http helm http://localhost:8787/mcp --header "Authorization: Bearer dev-api"
```

Then ask Claude to check something with you on your glasses, to look at your latest photo, or to listen for your messages and answer them. It hears you only while it is listening. Other MCP clients can use the same address and header.

## Send a card yourself

```sh
curl http://localhost:8787/v1/cards -H "Authorization: Bearer dev-api" -H "Content-Type: application/json" \
  -d '{"source": "my-script", "text": "Build 42 passed. Ship it?", "options": ["Ship it", "Wait"], "context": {"build": 42}}'
```

Leave out `options` for a plain message. Add `"urgency": "high"` to light it up right away. Your answer comes back with the same `context`:

```sh
curl "http://localhost:8787/v1/responses/next?source=my-script&wait=25" -H "Authorization: Bearer dev-api"
```

## Host it

The web app runs on Vercel and the server on Fly.io. The data is one SQLite file on the server's disk, with a copy in Neon Postgres every hour.

- **Server:** create a Fly.io app, put its name in `fly.toml`, and set the secrets listed in [`server/.env.example`](server/.env.example). Deploy with `fly deploy --ha=false`, because Helm needs exactly one machine.
- **Backup:** set `BACKUP_URL` to the address of a Neon database. A server that starts with an empty disk gets its newest copy back.
- **Web search:** set `TAVILY_KEY` from [tavily.com](https://tavily.com) and `DEEPSEEK_API_KEY` from [platform.deepseek.com](https://platform.deepseek.com), then switch it on under **Config**. Your questions go to both.
- **Calendar:** set `ICLOUD_ACCOUNT` to your Apple Account's email address and `ICLOUD_PASSWORD` to an app-specific password from [account.apple.com](https://account.apple.com), then switch it on under **Config**.
- **Watch remote:** set `REMOTE_TOKEN` to a new random key and switch on **Watch remote** under **Config**. Shortcuts can then press the buttons of the practice glasses: send a `POST` with the header `Authorization: Bearer <key>` to `/v1/remote/next`, `/back` or `/choose`. To talk, send `/listen`, dictate, and send `/speak` with the JSON `{"text": "..."}`.
- **Web app:** import the repo in Vercel with `web` as the root directory. Set `VITE_API_URL` to the server's address, `API_TOKEN` to the server's token, and `LOGIN_EMAIL` and `LOGIN_PASSWORD` to what you want to sign in with.
- **On/off button:** the web app can switch the server on and off. Set `FLY_APP` and `FLY_API_TOKEN` in Vercel. For database usage on the billing page, add `NEON_PROJECT_ID` and `NEON_API_KEY`.

## Inside the repo

| Folder | What's in it |
|---|---|
| `server/` | The screen, its modules and the API (TypeScript, Hono, SQLite) |
| `web/` | The web app (React, Vite) |
| `mcp/` | The tools agents use |
| `agents/` | A small example agent |
| `shared/` | Types, and how text is laid out on the glasses |
| `tests/` | Checks that this page matches the code |

To run every test you also need Python 3.13:

```sh
python3.13 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python check.py
```

GitHub runs them on every push, and deploys the server when they pass.

## Credits

The type in the web app is Old Standard and Source Serif 4, both under the SIL Open Font License. The letter widths of the glasses' font come from Even Realities' `@evenrealities/pretext`, under the MIT license. The ships are from an engraving in *Gleason's Pictorial*, 1851, in the public domain.
