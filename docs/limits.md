# Limits to address later

Noted 2026-12-23. "Confirmed" means we saw it in official docs, in source code or in the emulator.

| # | Limit | Status | Likely answer |
|---|---|---|---|
| 1 | Safari on iPhone has no Web Bluetooth | Confirmed | Native relay app: [iphone-relay.md](iphone-relay.md) |
| 2 | A web page must stay open to hold the glasses connection | Confirmed | Web page for desk testing, phone app for daily use |
| 3 | iOS gives a woken app about 10 seconds | Confirmed | Short requests, saved and retried |
| 4 | iPhone notifications don't wake sleeping glasses | Confirmed in source and emulator | Off for now (`CHECK_S = 0`). Later a timed check, or a firmware change |
| 5 | An iPhone app needs a paid Apple account and a cloud Mac build | Confirmed, price not checked | Decide before step 3 of the relay plan |
| 6 | Railway sleeps 5 to 10 minutes after its last outbound traffic, and the first request can return a 502 | Confirmed | Retries with an event ID |
| 7 | An open WebSocket or database pool keeps Railway awake | Confirmed | Plain HTTPS requests, close idle connections |
| 8 | Halo talks to one phone or computer at a time | Confirmed | Disconnect the Noa app first |
| 9 | No published battery figures for each mode | Confirmed gap | Measure: [battery-rules.md](battery-rules.md) |
| 10 | Any motion wakes the glasses from standby | Confirmed in source, cost unknown | Measure while worn |
| 11 | Always-on display, captions and listening cost the most charge | Expected, not measured | Short sessions only |
| 12 | The SDK's default photo size (512) fails on Halo | Confirmed in the emulator | Always pass `resolution=640` |
| 13 | The camera starts asleep after every script start | Confirmed in the emulator | Call `frame.camera.power_save(false)` first |
| 14 | The web SDK only loads in a browser, not in Node | Confirmed | Railway uses the Python SDK or plain bytes |

## What the emulator can't tell us

It draws the display and runs our script, but it doesn't model battery use, brightness, real Bluetooth timing or lost packets, or memory running out. It follows firmware 0.8.34, while the latest is 0.8.36.

Brilliant's own emulator tests gave 220 passes and 3 failures on this PC. None affects us: one needs a Windows permission for symlinks, one covers a function newer than the released package, and one is a far-future date that Windows can't handle.
