# Helm

Helm puts your agents on your smart glasses. Agents and other services send short cards and questions to Brilliant Labs Halo glasses, and you answer with one button. The web app shows the same cards and can answer them too.

You don't need glasses yet: they run in Brilliant's emulator, in a window on your computer.

## What works today

| | State |
|---|---|
| Questions from agents, answered on the glasses or on the web | Works, with emulated glasses |
| Cards from webhooks (GitHub, n8n and others) | Works |
| Rules for what may light up the glasses: quiet hours, an hourly limit, duplicates | Works |
| Web app: inbox, card studio, rules, webhooks, billing, server on/off | Works on your computer. Not on Vercel yet |
| Server and database | Online, on Fly.io and Neon. Off until you turn it on, and off again 5 minutes after you last used the web app |
| Real glasses | Not tried yet |
| Voice, photos, iPhone app | Not started |

What comes next is in the [feature ideas](docs/feature-ideas.md). The full state, with every setting and decision, is in the [spec sheet](docs/spec.md).

## Set up

You need Python 3.13 and Node 24. In this folder:

**Mac or Linux**

    python3.13 -m venv .venv
    .venv/bin/pip install -r requirements.txt
    for part in server mcp web agents; do npm install --prefix $part; done

**Windows (PowerShell)**

    python -m venv .venv
    .venv\Scripts\pip install -r requirements.txt
    foreach ($part in 'server','mcp','web','agents') { npm install --prefix $part }

## Try it

Use three terminals, each in this folder.

| | Mac or Linux | Windows (PowerShell) |
|---|---|---|
| 1. Server | `npm run dev --prefix server` | the same |
| 2. Glasses | `HELM_DEVICE_TOKEN=dev-device .venv/bin/python -m bridge` | `$env:HELM_DEVICE_TOKEN='dev-device'; .venv\Scripts\python -m bridge` |
| 3. Web app | `npm run dev --prefix web` | the same |

1. Open the address that the third terminal prints. Connect to `http://localhost:8787` with the token `dev-api`.
2. In the card studio, choose **Question**, write one and send it. It lights up in the glasses window.
3. Click that window and use the keyboard as the button: **Space** is a press (next option), **L** a long press (answer), and **D** a double press (later).

To connect an agent such as Claude, see [mcp/README.md](mcp/README.md).

## Check everything

    .venv/bin/python check.py          Mac or Linux
    .venv\Scripts\python check.py      Windows

This runs every test at the same time, in about a minute. They cover each part alone, the whole loop from agent to glasses and back, lost connections, random button presses, and a simulated day of battery use. The server, agent tools, agents and web app also fail when fewer than 95% of their functions are tested. More in [testing.md](docs/testing.md).

GitHub runs the same checks on every push and pull request, with a real Postgres database. A push to `main` that passes is deployed to Fly.io.

## Put it online

The web app goes on Vercel, the server on Fly.io, and the data in Neon. Follow [deploy.md](docs/deploy.md).

## Folders

| Folder | What it holds |
|---|---|
| [`server/`](server/README.md) | The API, the rules, webhooks and storage |
| [`mcp/`](mcp/README.md) | The tools that agents use |
| [`web/`](web/README.md) | The web app, and its on/off and billing functions |
| `bridge/` | Connects the glasses to the server |
| `device/` | The script on the glasses |
| `agents/` | A small agent, and a test of how well models use the glasses |
| `shared/` | Types, text wrapping and the font |
| `tests/` | Tests of the glasses, the bridge and everything together |

## Documents

| File | What it holds |
|---|---|
| [spec.md](docs/spec.md) | The current state of the system |
| [contract.md](docs/contract.md) | How the parts talk to each other |
| [deploy.md](docs/deploy.md) | How to put it online |
| [testing.md](docs/testing.md) | Every kind of test: what we have and what is next |
| [agents.md](docs/agents.md) | Cheap models and small agents, and how to test them |
| [battery-rules.md](docs/battery-rules.md) | How we keep battery use low |
| [feature-ideas.md](docs/feature-ideas.md) | All 25 feature ideas |
| [noa.md](docs/noa.md) | How Brilliant's own app and agent work, and what we can learn |
| [limits.md](docs/limits.md) | Known limits |
| [iphone-relay.md](docs/iphone-relay.md) | The iPhone plan |
| [halo-reference/](docs/halo-reference/README.md) | Brilliant's official documentation, under its own [licences](docs/halo-reference/licenses/) |
