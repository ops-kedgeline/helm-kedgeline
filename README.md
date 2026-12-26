# Helm

**Your agents, on your glasses.** An AI agent has a question. It lights up on your smart glasses, you hold one button to answer, and the agent carries on.

<p>
  <img src="web/test/reference/ask-3-lines.png" width="240" alt="On the glasses: Build 42 passed. Ship it? Ship it is selected">
  <img src="web/test/reference/ask-second-option.png" width="240" alt="On the glasses: Delete the old backups? Keep is selected">
  <img src="web/test/reference/watch.png" width="240" alt="On the glasses: 21:41 in the upper right">
</p>

Helm is built for the [Brilliant Labs Halo](https://brilliant.xyz). No glasses? It also runs in an emulator, in a window on your computer.

## What it does

- **Agents ask, you answer.** Any agent that speaks MCP, such as Claude, can ask a question with two or three options and wait for your choice.
- **Anything can send a card.** Point a webhook from GitHub, n8n or your own script at Helm, and choose what the card says.
- **It knows when to stay quiet.** Quiet hours, an hourly limit and your own rules decide what may light up the glasses. The rest waits until you press the button.
- **It tells the time.** Press the button and the time lights up in the corner. Press again for what is waiting. You can add the date, the battery and how much is waiting.
- **There's a web app too.** It shows what your glasses show, and keeps a captain's log of everything that happens. Answer from any browser, design cards with a pixel-exact preview, edit the rules, and see what hosting costs.
- **Take only what you need.** Every feature has its own switch. Turn off the ones you don't use, and Helm is just the time in the corner.
- **You can rehearse everything.** The web app has practice glasses, events to set off, and forms to send a webhook request or a photo your agent can look at. No glasses or agent needed.
- **It goes easy on the battery.** The display is dark and the glasses sleep until there is something to show.

## How it works

```
agents, webhooks  →  server  →  bridge  →  glasses
                       ↕
                    web app
```

The server collects cards and decides which ones may light up. The bridge carries them to the glasses, and your answer back. For now the bridge runs on your computer, with the emulated glasses. Real glasses and an iPhone app come next.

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
2. Under **Drills**, press **Question**.
3. Answer it in the glasses window. **Space** moves to the next option, **L** answers, and **D** saves it for later.
4. While the glasses are dark, press **Space** for the time, and again a second later for what is waiting.
5. Read what happened in the **Log**.

You can skip the bridge: put on the practice glasses under **Drills** and answer right in the browser.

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

Then ask Claude to check something with you on your glasses, or to look at your latest photo. Other MCP clients can use the same address and header.

## Host it

The web app runs on Vercel, the server on Fly.io, and the data lives in Neon Postgres.

- **Server:** create a Fly.io app, put its name in `fly.toml`, and set the secrets listed in [`server/.env.example`](server/.env.example). Deploy with `fly deploy --ha=false`, because Helm needs exactly one machine.
- **Web app:** import the repo in Vercel with `web` as the root directory. Set `VITE_API_URL` to the server's address, `API_TOKEN` to the server's token, and `LOGIN_EMAIL` and `LOGIN_PASSWORD` to what you want to sign in with.
- **On/off button:** the web app can switch the server on and off, and the server turns itself off when you stop using it. Set `FLY_APP` and `FLY_API_TOKEN` in Vercel. For database usage on the billing page, add `NEON_PROJECT_ID` and `NEON_API_KEY`.

## Inside the repo

| Folder | What's in it |
|---|---|
| `server/` | The API, the rules and the webhooks (TypeScript, Hono, Postgres) |
| `web/` | The web app (React, Vite) |
| `mcp/` | The tools agents use |
| `bridge/` | The link between the server and the glasses (Python) |
| `device/` | The script that runs on the glasses (Lua) |
| `agents/` | A small example agent |
| `shared/` | Types, text layout and the font |
| `tests/` | Tests for the glasses, the bridge and everything together |

Run every test with `.venv/bin/python check.py`. GitHub runs them on every push, and deploys the server when they pass.

## Credits

The type is Old Standard and Source Serif 4, and dogica on the glasses, all under the SIL Open Font License. The ships are from an engraving in *Gleason's Pictorial*, 1851, in the public domain.
