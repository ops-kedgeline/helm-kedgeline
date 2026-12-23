# Helm

Helm puts your agents on your smart glasses. Agents and other services send short cards and questions to Brilliant Labs Halo glasses, and you answer with one button. No glasses are needed yet: everything runs on this PC in Brilliant's emulator.

Start with the [spec sheet](docs/spec.md). It covers the parts, features, settings and decisions.

## Set up

Needs Python 3.13 and Node 24. From this folder:

    python -m venv .venv
    .venv\Scripts\pip install -r requirements.txt
    npm install --prefix server
    npm install --prefix mcp
    npm install --prefix web
    npm install --prefix agents

## Try it

Three terminals (PowerShell), each in this folder:

    npm run dev --prefix server

    $env:HELM_DEVICE_TOKEN='dev-device'; .venv\Scripts\python -m bridge

    npm run dev --prefix web

The second opens the glasses in a window: **Space** = press, **D** = double press, **L** = long press. The third prints the web address. Connect to `http://localhost:8787` with the token `dev-api`, then send a question from the card studio.

To connect an agent, see [mcp/README.md](mcp/README.md).

## Put it online

The web app goes on Vercel, and the server on Fly.io with a Neon database. Follow [docs/deploy.md](docs/deploy.md).

## Check everything

    .venv\Scripts\python check.py

GitHub runs the same checks on every push and pull request. A push to `main` that passes is deployed.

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
| [limits.md](docs/limits.md), [iphone-relay.md](docs/iphone-relay.md) | Known limits, and the iPhone plan |
| [halo-reference/](docs/halo-reference/README.md) | Brilliant's official documentation, under its own [licences](docs/halo-reference/licenses/) |
