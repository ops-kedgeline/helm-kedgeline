# Helm web app

Answer what your agents ask, design cards with an exact preview of the glasses, choose what gets through, and manage webhooks. A static Vite and React build that talks to `server/` over the API in [docs/contract.md](../docs/contract.md).

## Run it

```
npm install
npm run mock     # stand-in server on http://localhost:8787, token dev-token
npm run dev      # in a second terminal
```

`EMPTY=1` starts the mock without example data, `PORT` moves it. Other commands: `npm test`, `npm run typecheck`, `npm run build`, and `npm run preview`, which serves the build with the headers from `vercel.json`.

## Host it on Vercel

The whole setup, server included, is in [docs/deploy.md](../docs/deploy.md). For the web app:

- Set the project's root directory to `web`, and leave "Include source files outside of the Root Directory" on: the build imports `../shared`.
- `VITE_API_URL` presets the server address. It ends up in the public build, so never put a token in a `VITE_` variable.
- The address is `helm.kedgeline.com`. Add it to the Vercel project under Domains, then add the record Vercel shows to kedgeline.com's DNS at Cloudflare, as "DNS only". The main site's records stay as they are.
- List every address the web app is opened from in the server's `WEB_ORIGINS`, such as `https://helm.kedgeline.com`, or the browser will block the web app's requests.
- The server address is typed in at runtime, so the Content-Security-Policy lets the page connect to any `https:` address and to localhost. Once the server has a fixed address, put that in `connect-src` in `vercel.json` instead.

The token is kept in this browser's localStorage until you disconnect.

## The functions

`api/power.ts` runs on Vercel, not in the browser. It holds a Fly.io token that can manage only the server's app, and answers only to the server's `API_TOKEN`. The variables it needs are in [docs/deploy.md](../docs/deploy.md). `api/billing.ts` is the same kind of function for the Billing screen: it asks Fly.io, Neon and Vercel what the project costs.

`npm run dev` runs both with the variables in `web/.env.local`, which git ignores. Without that file the button is hidden. For the page to reach the online server from this computer, `WEB_ORIGINS` must contain `http://localhost:5173`.

## The preview

`src/render.ts` draws the text with `shared/dogica8.json` and the layout in `device/main.lua`. The tests compare it pixel for pixel with pictures of that script running in the emulator, in `test/reference/`. If the glasses' layout changes, run `.venv\Scripts\python.exe web\test\reference\make.py` from the project root, then `npm test`.

## Requests

The inbox refreshes every 10 seconds, only while its tab is visible. The other screens read the status when they open. What you do on the page is reported at most once per 5 seconds, so that the server stays on; that doesn't touch the database. Each request keeps the server and database awake, so think before adding more.
