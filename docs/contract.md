# Contract between the parts

Types and text rules live in [shared/contract.ts](../shared/contract.ts). This page covers behaviour. If the two disagree, stop and fix both.

```
agents ---- mcp/ ----+
services - webhooks -+-> server/ (Railway, Neon) <-> bridge/ (stands in for the phone) <-> device/ (glasses)
you ------- web/ ----+
```

| Folder | Language | Owns |
|---|---|---|
| `shared/` | TypeScript, JSON | Types, wrapping, font, fixtures |
| `server/` | TypeScript on Node 24, Hono, Postgres | Cards, gate, webhooks, device API |
| `mcp/` | TypeScript, MCP SDK | Agent tools, a thin client of the server API |
| `web/` | TypeScript, Vite, React | Inbox, card studio, rules, webhooks, status |
| `device/`, `bridge/`, `tests/` | Lua, Python 3.13 | Glasses script, relay stand-in, emulator tests |

## Principles

1. **Battery first.** See [battery-rules.md](battery-rules.md). Not sending is the cheapest option.
2. **Nothing is lost silently.** A held or dropped card stays in history with a reason.
3. **Looking never acts.** A single press only moves between options. Only a long press answers.
4. **Retries are safe.** Events carry an ID; the first answer wins.
5. **Webhooks are untrusted.** They can create info cards only, never asks.

## HTTP API

JSON everywhere. Errors are `{"error": "plain sentence"}` with 400, 401, 404, 409 or 422. Bearer token in `Authorization`. `API_TOKEN` is for agents and the web app, `DEVICE_TOKEN` is for the bridge, and neither works for the other's routes.

| Route | Token | Does |
|---|---|---|
| `GET /healthz` | none | `{"ok": true}` without touching the database |
| `POST /v1/cards` | API | `{text, source, body?, urgency?="normal", dedupe_key?, ttl_s?}` returns 201 Card. Text too long for 4 lines is cut, and the full text is kept at the start of `body` |
| `POST /v1/asks` | API | `{question, options, source, body?, urgency?, confirm?=false, ttl_s?=3600, idempotency_key?}` returns 201 Card. 422 if the question needs more than 3 lines, or options are not 2 to 3 unique non-empty strings of at most 11 characters. The same `idempotency_key` returns the first card with 200 |
| `GET /v1/cards?status=&kind=&limit=50&before=<id>` | API | `{"cards": [...]}`, newest first |
| `GET /v1/cards/:id?wait=0..25` | API | Card. With `wait` on an ask, holds until it is closed or the seconds pass |
| `POST /v1/cards/:id/answer` | API | `{option}` returns Card. 409 if already closed |
| `POST /v1/cards/:id/dismiss` | API | Card. 409 if already answered or expired |
| `GET /v1/gate`, `PUT /v1/gate` | API | GateSettings, replaced whole |
| `GET /v1/hooks` | API | `{"hooks": [{id, name, template, created_at, last_used_at}]}`, never the secret |
| `POST /v1/hooks` | API | `{name, template?}` returns 201 with `path` (`/hooks/<id>/<secret>`), shown once. Only a hash of the secret is stored |
| `DELETE /v1/hooks/:id` | API | 204 |
| `POST /hooks/:id/:secret` | the secret | Any JSON. Returns 202 `{"id", "status"}`; 404 for a wrong id or secret |
| `GET /v1/status` | API | `{device: {last_seen_at, battery}, counts: {queued, held, open_asks}, now_last_hour}` |
| `POST /mcp` | API | The agent tools in `mcp/`, over Streamable HTTP |
| `GET /v1/device/next?wait=0..25` | device | `{"card": Card}` for the next queued card, or 204. Does not change it |
| `POST /v1/device/events` | device | DeviceEvent returns `{"applied": true}`, or `false` for a repeated `event_id` or a card that is already closed |
| `POST /v1/device/glance` | device | `{event_id}` returns Glance. The same `event_id` returns the same Glance |

**Webhook text:** `template` such as `{{repository.name}}: {{action}}` reads dotted paths, and missing ones become empty. Without a template, use the first string found among `text`, `message`, `title`, `subject`, `summary`, else `"<name>: new event"`. `source` is the hook's name. Bodies over 256 KB are refused with 413.

**CORS:** allow the origins listed in `WEB_ORIGINS` (comma-separated).

## Gate

Runs once when a card is created. First match decides:

1. Same `source` and `dedupe_key` as an open (`queued`/`held`) or recent (10 minutes) card: no new card. Add 1 to `repeats` on the old one, update its text, and return it with 200.
2. First matching rule: `now`, `hold` or `drop`. **Asks are never dropped:** `drop` on an ask means `hold`.
3. No rule: asks and `high` go `now`; everything else goes `hold`.

Then `now` becomes `hold` during quiet hours or once `max_now_per_hour` is reached. `high` asks ignore both. `now` gives status `queued`, `hold` gives `held`, `drop` gives `dropped`. `gate_reason` says why, for example `"held: quiet hours"`.

Defaults: no rules, no quiet hours, 12 per hour.

## Card life

- Info: `queued` or `held` -> `delivered`.
- Ask: `queued` or `held` -> `delivered` -> `answered`. `timeout` or `later` moves it to `held`, so it never lights the glasses again by itself.
- `expires_at` passing closes any card that is not already closed or delivered info. Check it when reading, not with a timer.
- `next` order: asks first, then `high`, then oldest.

**Glance** (button pressed while dark): the oldest open ask if there is one, held or delivered. Otherwise a digest of held info cards: line 1 `"<n> new"`, then up to 3 lines, each a card's text on one line cut to 13 characters, high urgency first, then newest. All held info cards counted become `delivered`. Otherwise `empty`.

## Messages between bridge and glasses

One Bluetooth packet each, at most 200 bytes. `seq` is 1 to 255, chosen by the bridge, which remembers which card it means.

To the glasses, `[code][length of payload, 2 bytes, big-endian][payload]`:

| Code | Payload |
|---|---|
| `0x0a` card | `[seq][ASCII text]` |
| `0x0b` ask | `[seq][flags][question][0x1f][option 1][0x1f][option 2]` and maybe `[0x1f][option 3]`. Flag bit 0 = confirm |

From the glasses, `[0x20][ASCII words]`:

| Words | Meaning |
|---|---|
| `awake` | Woken over Bluetooth, but no message arrived. Send it again |
| `got <seq> <battery>` | Arrived and is being shown. Battery is a whole percent |
| `answer <seq> <n>` | Option n was chosen, counting from 0 |
| `later <seq>` | Double press on an ask |
| `timeout <seq>` | An ask went dark unanswered |
| `glance` | Button pressed while dark |

A repeated `seq` is answered with `got` but not shown twice in a row.

If no `got` comes back, the glasses may still have shown the message: only the receipt may be lost. So the bridge sends the same card again under the same `seq`, unless the wearer pressed the button to see it. `answer`, `later` and `timeout` also prove that a message arrived, and count even if they come after the bridge gave up. One gap is left: if a different card is shown before the retry, an info card can be shown a second time.

## On the glasses

- **Card:** 4 seconds. Any press darkens it.
- **Ask:** question on lines 1 to 3, `> option` on line 4. 8 seconds, restarted by each press. Single = next option. Long = answer. Double = later. No wrap-around surprises: after the last option comes the first.
- **Confirm:** after the long press, shows `Send?`, the option, and `hold = yes`. Long = answer. Single, double or 8 seconds = back to dark, reported as `later`.
- **Dark:** single press sends `glance`, then waits 3 seconds in the dark for a message. If none comes, it shows the last info card.
- iPhone notifications stay supported but are off by default (`CHECK_S = 0`), so the glasses sleep until something wakes them.
