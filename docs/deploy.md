# Put Helm online

One repo, two hosts and a database.

| Part | Host | Settings in the repo | Updates when |
|---|---|---|---|
| `web/` | Vercel | [web/vercel.json](../web/vercel.json) | You push to `main` |
| `server/`, with `mcp/` inside | Fly.io | [fly.toml](../fly.toml), [server/Dockerfile](../server/Dockerfile) | You push to `main` and the checks pass: [ci.yml](../.github/workflows/ci.yml). By hand: `fly deploy --ha=false` |
| Database | Neon | none | The server creates its tables when it starts |

The server can't run on Vercel: it holds waiting requests in memory, so it must be one process that stays up. A button in the web app turns it on and off. The glasses emulator keeps running on your computer and connects to the online server.

The repo is public. Tokens and the database address go in Fly's secrets, never in a file here.

## 1. Database

Create a project on Neon in **us-east-1**, close to the Fly machine in `iad`, at the smallest size:

    npx neon@latest auth
    npx neon@latest projects create --name helm --region-id aws-us-east-1 --cu 0.25 --database helm --role helm --no-secrets
    npx neon@latest connection-string --project-id <project id> --database-name helm --role-name helm --pooled

For the billing page, make a key that can see only this project:

    npx neon@latest api-keys create --name helm-billing --project-id <project id>

On the Free plan a project that reaches a limit stops until the next month. It isn't charged.

## 2. Server

Install Fly's command line and sign in:

    brew install flyctl
    fly auth login

From the repo root on a Mac, make two tokens and keep them in a password manager:

    API_TOKEN=$(openssl rand -hex 32); DEVICE_TOKEN=$(openssl rand -hex 32)
    echo "API_TOKEN $API_TOKEN"; echo "DEVICE_TOKEN $DEVICE_TOKEN"

Create the app, set its secrets and deploy:

    fly apps create helm-kedgeline-api
    fly secrets set API_TOKEN="$API_TOKEN" DEVICE_TOKEN="$DEVICE_TOKEN" \
      WEB_ORIGINS="https://helm.kedgeline.com" DATABASE_URL="<Neon connection string>"
    fly deploy --ha=false

- **Always use `--ha=false`.** Without it, a first deploy starts two machines, and answers would get lost between them. `fly scale count 1` goes back to one.
- **Never set `HELM_DEV`** on Fly. It switches to tokens that everyone can read in this repo.
- If the name is taken, choose another and change `app` in `fly.toml`.

Check it within 5 minutes, before the server turns itself off. This should show `{"ok":true}`:

    curl https://helm-kedgeline-api.fly.dev/healthz

To let GitHub deploy each push to `main`, give it its own token:

    fly tokens create deploy --app helm-kedgeline-api --name github-deploy --expiry 8760h | gh secret set FLY_API_TOKEN

It expires after a year. Make a new one the same way.

## 3. Web app

1. In Vercel, import this GitHub repo and set the root directory to `web`. Leave "Include source files outside of the Root Directory" on, because the build uses `shared/`.
2. Add these variables, for Production only. They run the on/off button and the billing page. Never put a token in a `VITE_` variable, because it ends up in the public page.

   | Variable | Value |
   |---|---|
   | `VITE_API_URL` | `https://helm-kedgeline-api.fly.dev` |
   | `FLY_APP` | `helm-kedgeline-api` |
   | `API_TOKEN` | The same `API_TOKEN` as on Fly |
   | `FLY_API_TOKEN` | What this prints. It can manage only this app, for a year: `fly tokens create deploy --app helm-kedgeline-api --name vercel-power --expiry 8760h` |
   | `NEON_PROJECT_ID`, `NEON_API_KEY` | The project and the key from step 1 |
   | `BILLING_VERCEL_TOKEN`, `BILLING_VERCEL_TEAM` | Optional: a Vercel token and the team's ID, to show Vercel's own charges. It also needs "Automatically expose System Environment Variables" on |

3. Deploy, and copy the project's production address, such as `https://<project>.vercel.app`.
4. Let that address call the server. No slash at the end:

       fly secrets set WEB_ORIGINS="https://helm.kedgeline.com,https://<project>.vercel.app"

5. Open the web app and connect to the server address with `API_TOKEN`.

Preview deployments get a new address each time, which `WEB_ORIGINS` doesn't list, so they load but can't reach the server. Test on the production address.

For `helm.kedgeline.com`, see [web/README.md](../web/README.md).

## On and off

The button is at the top right of the web app. The server also turns itself off 5 minutes after you last did something in the web app: opened it or came back to it, pressed, typed or scrolled. The time left is shown next to the button. A page that is only open doesn't count, and neither do the glasses, agents and webhooks. So click in the page now and then while you test with them. `HELM_IDLE_OFF_MIN` in `fly.toml` sets the minutes.

Off stays off: no request, webhook or `fly deploy` turns the server back on. While it is off, webhooks and agent questions fail, and nothing keeps them for later. Stored cards stay in the database.

You can sign in while the server is off. From a terminal, `fly machine list` shows the machine, and `fly machine start <id>` and `fly machine stop <id>` do the same as the button.

When the glasses are here and it should always be reachable, remove `HELM_IDLE_OFF_MIN`, and set `auto_start_machines = true` and `auto_stop_machines = "suspend"` in `fly.toml`. The server then sleeps and wakes by itself.

## 4. Glasses

Run the emulator on your computer against the online server, from the repo root.

Mac:

    HELM_API_URL='https://helm-kedgeline-api.fly.dev' HELM_DEVICE_TOKEN='<DEVICE_TOKEN>' .venv/bin/python -m bridge

Windows (PowerShell):

    $env:HELM_API_URL='https://helm-kedgeline-api.fly.dev'; $env:HELM_DEVICE_TOKEN='<DEVICE_TOKEN>'; .venv\Scripts\python -m bridge

Send a question from the card studio. It should light up in the emulator window, and the answer should appear in the inbox.

## Cost

Fly's prices on 2026-12-23, from [its pricing page](https://fly.io/docs/about/pricing/):

- The Billing screen shows the real figures. The rest here is only for planning.
- The machine is billed by the second while it is on: $2.19 for a whole month. Off, it costs only its disk, at $0.15 per GB a month.
- It turns itself off 5 minutes after you last used the web app.
- A personal organization on the Free plan, with a card added, gets $5 of usage a month. All its apps share that.

## If something fails

| What you see | Likely cause |
|---|---|
| "The server did not answer." in the web app | The page's address is missing from `WEB_ORIGINS`, or the server is down |
| No on/off button | A variable from step 3 is missing in Vercel, `API_TOKEN` differs from the one on Fly, or you are connected to another server. Vercel needs a new deploy after a variable changes |
| Vercel's build log says "Cannot find type definition file" | Harmless. The build still finishes |
| "Fly.io answered with an error (401)." or (403) | `FLY_API_TOKEN` is wrong or has expired |
| "The server refused the token." | `DEVICE_TOKEN` was entered instead of `API_TOKEN`, or part of the token is missing |
| `fly logs` shows "Set API_TOKEN and DEVICE_TOKEN" | A secret is missing |
| The server turns off while you use it | Nothing was pressed, typed or scrolled in the web app for 5 minutes |
| Cards vanish after a deploy | `DATABASE_URL` is missing |
| Answers sometimes arrive late or not at all | Two machines are running. Check with `fly status` |
