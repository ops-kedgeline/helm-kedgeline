# Halo developer reference

Local copy of the developer documentation for Brilliant Labs Halo, collected 2026-12-23. Everything in the subfolders is an unmodified copy of an official file, though some were renamed. This README is the only file written for this project.

## How a Halo app works

An app is two programs that talk over Bluetooth LE:

- **Host app**, in Python, Flutter or TypeScript. It holds most of the logic.
- **Device app**, in Lua 5.4. It runs an event loop on the glasses and uses the `frame.*` API.

They exchange messages tagged with a one-byte code, which must match on both sides. The lifecycle is the same in every SDK:

```
connect → upload standard Lua libs → upload your Lua app → start it → exchange messages → stop
```

The API is called `frame.*` because it is shared with the older Frame glasses. On Halo, `halo.*` is an alias for the same table.

## Where to start

1. [sdk/building-an-app.md](sdk/building-an-app.md): the pattern, lifecycle and common mistakes
2. The quickstart for your platform (next table)
3. [official/halo-sdk-lua.md](official/halo-sdk-lua.md): the on-device API

## Choosing an SDK

Versions are the ones published on 2026-12-23.

| | Python | Flutter | Web Bluetooth (TypeScript) |
|---|---|---|---|
| Runs on | Windows, macOS, Linux | iOS, Android | Chromium browsers on desktop and Android; not Safari or Firefox |
| Install | `pip install brilliant-sdk` | `flutter pub add brilliant_sdk` | `npm install brilliant-sdk` |
| Bluetooth package | `brilliant-ble` 3.5.1 | `brilliant_ble` 5.3.0 | `brilliant-ble` 1.2.0 |
| Message package | `brilliant-msg` 7.3.0 | `brilliant_msg` 4.3.0 | `brilliant-msg` 3.2.0 |
| App scaffolding | none | `simple_brilliant_app` 9.1.2 | none |
| Quickstart | [quickstart](sdk/python/quickstart.md) | [quickstart](sdk/flutter/quickstart.md) | [quickstart](sdk/webbluetooth/quickstart.md) |
| Examples | [ble](sdk/python/brilliant_ble-examples.md), [msg](sdk/python/brilliant_msg-examples.md) | [examples](sdk/flutter/examples.md) | [examples, with source](sdk/webbluetooth/examples.md) (150 KB) |
| API reference | [ble](https://brilliant-ble.readthedocs.io/), [msg](https://brilliant-msg.readthedocs.io/) | [ble](https://pub.dev/documentation/brilliant_ble/latest/), [msg](https://pub.dev/documentation/brilliant_msg/latest/) | [demos and TypeDoc](https://brilliantlabsar.github.io/brilliant_sdk/) |

**No glasses needed to start.** `pip install halo-emulator` (3.0.0) runs the Lua half of an app on your computer, whichever host language you use. It needs Python 3.10 or later. See [sdk/python/halo_emulator.md](sdk/python/halo_emulator.md).

## Known traps

The official documents contradict each other in places. These points were checked against the source code at the commits listed under [Sources](#sources).

| Topic | What is correct |
|---|---|
| `frame.sleep(n)` | With `n` above 0 it is an ordinary delay, safe in loops. `frame.sleep()` and `frame.sleep(0)` **power the glasses down**. The website's table describes only the power-down. |
| Blank display | Call `frame.display.power_save(false)` first. The display is off after boot, and the website's hello-world examples leave this out. The emulator draws either way, so it won't catch the mistake. |
| Website's Web Bluetooth `brilliant-msg` example | Out of date. It uses `uploadStdluaLibs([...strings])`, `new BrilliantMsg(ble)` and `TxSprite.fromPngBytes`. Current code has `uploadStdLuaLibs([StdLua.X])`, `new BrilliantMsg()` and `TxSprite.fromIndexedPngBytes`. `uploadFrameApp` takes the Lua source, not a path. Use the quickstart. |
| Website's Flutter `FrameVisionAppState` | Renamed to `BrilliantVisionAppState`. |
| Website says the emulator isn't on PyPI | It is. |
| "~30 KB heap" in the SDK guides | Doesn't match Halo. The firmware docs give about 690 KB in total and about 440 KB for one object. `frame.memory()` reports it live (firmware 0.8.34+). |
| `frame.stay_awake()` | Does nothing on Halo. |
| `frame.SE_REVISION` | No longer set. Use `frame.get_se_revision()`. |
| `require()` | Runs the file again on every call, with no cache. Load `data.min` once and pass it around. |
| Drawing coordinates | Must be integers. Use `w // 2`, not `w / 2`. |
| Old names in tutorials | `frame_ble`, `frame_msg` and `FrameBle` are the previous SDK. See the migration guides. |

These firmware functions are missing from the website but documented in [firmware/PROTOCOL.md](firmware/PROTOCOL.md): `bluetooth.connection_interval`, `bluetooth.receive_buffer_size`, `camera.is_awake`, `microphone.aec_tune`, `microphone.le_audio`, `speaker.invert`, `speaker.le_audio`, `speaker.stats` and `watchdog.last_reset`.

## Key limits

| | |
|---|---|
| Display | 256×256, round, no double buffering |
| Camera | 640×480 sensor, JPEG output, about 16–80 KB per photo |
| Microphone and speaker | PCM or LC3 at 8 or 16 kHz |
| File storage | About 120 KB |
| Input | Button (single, double, long) and taps (single, double, triple) |
| Button holds | Reserved by the system: 2 s powers off, 5 s opens pairing, 15 s factory resets and shuts down |
| Connections | One host at a time, up to 5 paired |
| Compass | `imu.direction().heading` is always 0. Compute heading on the host. |

## What's in each folder

**[official/](official/)**: the Halo pages from docs.brilliant.xyz
- [halo-sdk.md](official/halo-sdk.md): development options
- [halo-sdk-lua.md](official/halo-sdk-lua.md): full on-device API
- [halo-sdk-bluetooth-specs.md](official/halo-sdk-bluetooth-specs.md): the Bluetooth protocol, for working without an SDK
- [halo-sdk-python.md](official/halo-sdk-python.md), [halo-sdk-flutter.md](official/halo-sdk-flutter.md), [halo-sdk-webbluetooth.md](official/halo-sdk-webbluetooth.md): SDK pages, partly out of date (see above)
- [hardware.md](official/hardware.md), [using-halo.md](official/using-halo.md), [halo.md](official/halo.md): hardware, controls, setup

**[sdk/](sdk/)**: guides from the SDK repository
- [overview.md](sdk/overview.md), [repo-guide.md](sdk/repo-guide.md): architecture and repository layout
- [lua-api-condensed.md](sdk/lua-api-condensed.md): short version of the `frame.*` API
- [python/](sdk/python/), [flutter/](sdk/flutter/), [webbluetooth/](sdk/webbluetooth/): package readmes, examples, changelogs, migration guides

**[firmware/](firmware/)**: how the device behaves, from the firmware repository (latest release 0.8.36)
- [PROTOCOL.md](firmware/PROTOCOL.md): the most complete `frame.*` reference
- [LUA_RUNTIME.md](firmware/LUA_RUNTIME.md), [PM_SLEEP.md](firmware/PM_SLEEP.md), [BLE_SERVICES.md](firmware/BLE_SERVICES.md), [BUTTON_LED_GUIDE.md](firmware/BUTTON_LED_GUIDE.md), [PAIRING.md](firmware/PAIRING.md)
- [CHANGELOG.md](firmware/CHANGELOG.md): which firmware added which function
- [FLASHING.md](firmware/FLASHING.md), [SETUP.md](firmware/SETUP.md): updating and building firmware

**[noa-app/](noa-app/)**: from Brilliant's open-source companion app
- [HALO_BLE_PROTOCOL.md](noa-app/HALO_BLE_PROTOCOL.md): how a production app handles connection, uploads and audio
- [MINI_APPS.md](noa-app/MINI_APPS.md): no-code apps built and published inside Noa, separate from the SDK

Some links inside the copied files point to other files in their original repository or website and won't open here.

## Sources

| Repository | Commit | License |
|---|---|---|
| [docs](https://github.com/brilliantlabsAR/docs) | `9b35c95` | ISC |
| [brilliant_sdk](https://github.com/brilliantlabsAR/brilliant_sdk) | `8825583` | BSD 3-Clause |
| [halo-firmware](https://github.com/brilliantlabsAR/halo-firmware) | `427ceaa` | Mixed. Its readme lists `applications/halo/` as Apache 2.0. |
| [noa-app](https://github.com/brilliantlabsAR/noa-app) | `1935511` | Apache 2.0 |

The licence texts are in [licenses/](licenses/). For halo-firmware, the readme says each file's own terms apply; its root licence text is included.

The SDK and firmware change often, so check the changelogs before relying on a detail here.
