# Helm

**Your agents, on your glasses.** An AI agent has a question. It lights up on your smart glasses, you hold one button to answer, and the agent carries on.

<p>
  <img src="web/test/reference/ask-full.png" width="240" alt="On the glasses: Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it? Below are Ship it, Wait and Ask later, and Ship it is selected">
  <img src="web/test/reference/card-full.png" width="240" alt="On the glasses: a storm warning of nine lines that fills the round screen">
  <img src="web/test/reference/bar-full.png" width="240" alt="On the glasses: 21:41 at the top, and below it a battery with 85 and an envelope with 4">
</p>

Helm is built for the [Brilliant Labs Halo](https://brilliant.xyz). No glasses? It also runs in an emulator, in a window on your computer.

## What it does

- **Agents ask, you answer.** Any agent that speaks MCP, such as Claude, can ask a question with two or three options and wait for your choice. The question and the options share the screen: short options move side by side to make room for a long question, and a very long one goes on to a second page.
- **Anything can send a card.** Your own scripts and services can, with one request to the API.
- **It knows when to stay quiet.** Only questions and urgent cards light up the glasses, up to an hourly limit. The rest waits until you press the button. About 35 words fit on the screen at once, and only a longer message comes in pages.
- **It tells the time.** Press the button and the time lights up at the top, with the battery and how many questions and cards are waiting. Keep pressing to go through them one by one.
- **It keeps the half hours.** The same bar also lights up by itself for 5 seconds at every full and half hour. You can switch that off.
- **You choose the controls.** Press, hold, press twice, or tap the frame once, twice or three times. Decide in the web app what each one does. Taps start switched off.
- **You can talk back.** Hold the button and say "helm" and then your message, or hold it on a card to reply to that card. For now you type what you would say; the microphone comes later.
- **It keeps your to-dos.** Hold the button and say "todo", and your list lights up. Press to scroll when it is long. Hold the button there to have your agent add something or cross it off.
- **It knows your day.** Say "today" and what is left of today lights up, and then tomorrow, from your iCloud calendars. Helm only reads them.
- **It has a small agent of its own.** Give the server a DeepSeek key and it answers short questions and looks after your to-dos, with a daily limit so it stays cheap. Or leave it off and use your own agent.
- **There's a web app too.** It shows what your glasses show, and keeps a captain's log of everything that happens. Answer from any browser, decide who can reach you, and see what hosting costs.
- **It fits on your phone.** Add the web app to your Home Screen and it opens on what the glasses show, with nothing around it. The ship's wheel opens the menu.
- **You decide what's on.** Agents, the to-do list, the calendar and Helm's own agent each have a switch. With all of them off, Helm is just a clock.
- **You can rehearse everything.** The simulator has practice glasses that show exactly what the real ones would, and a card and a question to send them. No glasses or agent needed.
- **It goes easy on the battery.** The display is dark and the glasses sleep until there is something to show.

## How it works

```
agents, webhooks  →  server  →  bridge  →  glasses
                       ↕
                    web app
```

The server collects cards and decides which ones may light up. The bridge carries them to the glasses, and your answer back. For now the bridge runs on your computer, with the emulated glasses. Real glasses and an iPhone app come next.

Everything that shows up on the glasses is a card: up to ten lines of text on a screen, and options if there is something to choose. It stays lit for as long as it takes to read. The to-do list, the calendar, webhooks and agents are modules that publish cards, and what you choose or say goes back to the one that sent it. A new module is one small class in `server/src/modules/`.

## Try it

You need Python 3.13 and Node 24.

```sh
python3.13 -m venv .venv
.venv/bin/pip install -r requirements.txt
for part in server mcp web agents; do npm install --prefix $part; done
```

Then start each of these in its own terminal:

```sh
npm run dev --prefix server
HELM_DEVICE_TOKEN=dev-device .venv/bin/python -m bridge
npm run dev --prefix web
```

1. Open http://localhost:5173 and connect to `http://localhost:8787` with the token `dev-api`.
2. In the **Simulator**, press **Question** to send one.
3. Answer it in the glasses window. **Space** goes round the options, **L** answers, and **D** goes back to the time, then out.
4. While the glasses are dark, press **Space** for the time. Press it again for the first thing that is waiting, and again for the next. The time stays until ten seconds after your last press.
5. While they are dark, press **L** to speak. Type `helm`, a space and your message in the bridge's terminal, press Enter there, then press **Space** in the glasses window to send it. **T**, **2** and **3** tap the frame once, twice and three times, once taps are switched on. With the to-do list switched on under **Config**, type `todo` instead to see your list.
6. Read what happened in the **Log**.

You can skip the bridge: put on the practice glasses in the **Simulator** and use the **Next**, **Speak** and **Back** buttons right in the browser.

<details>
<summary>On Windows (PowerShell)</summary>

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
foreach ($part in 'server','mcp','web','agents') { npm install --prefix $part }

# One terminal each
npm run dev --prefix server
$env:HELM_DEVICE_TOKEN='dev-device'; .venv\Scripts\python -m bridge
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
| `bridge/` | The link between the server and the glasses (Python) |
| `device/` | The script that runs on the glasses (Lua) |
| `agents/` | A small example agent |
| `shared/` | Types, text layout and the font |
| `tests/` | Tests for the glasses, the bridge and everything together |

Run every test with `.venv/bin/python check.py`. GitHub runs them on every push, and deploys the server when they pass.

## Credits

The type in the web app is Old Standard and Source Serif 4, both under the SIL Open Font License. The glasses use the 8x13 font from the X Window System, in the public domain. The ships are from an engraving in *Gleason's Pictorial*, 1851, in the public domain.
