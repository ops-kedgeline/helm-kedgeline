# Kinds of tests

Researched 2026-12-23. Run everything we have with `check.py` ([how](../README.md#check-everything)).

**Have** = in the project. **Part** = some of it. **No** = not started.

## What we can test on this PC

| # | Kind | The question it answers | Us | How |
|---|---|---|---|---|
| 1 | Unit | Does one rule work alone? | Have | Gate rules, wrapping, webhook templates |
| 2 | Integration | Do a part's pieces work together? | Have | Server with a database built in. On GitHub also with a real Postgres, as in production |
| 3 | Contract | Do the parts agree on messages? | Part | Shared fixtures and types. Next: check every server reply against one schema, so our stand-in servers can't drift from the real one |
| 4 | End to end | Does the whole loop work? | Have | Agent, server, bridge, glasses script, and back |
| 5 | Device simulation | Does the glasses script behave? | Have | Brilliant's emulator |
| 6 | Picture comparison | Does the screen look exactly right? | Part | Web preview against the emulator, pixel for pixel. Next: the web app's own screens, with [Playwright](https://playwright.dev/docs/test-snapshots) |
| 7 | Light budget | Does a screen stay under 2% light? | Have | Measured from emulator pictures |
| 8 | Battery behaviour | Does it sleep when it should? | Have | Dark and asleep at rest. A simulated day with limits on lit seconds, light, time awake, wake-ups and messages |
| 9 | Random sequences | Which odd order of events breaks it? | Have | Random presses, messages, motion and junk on the glasses, and random calls and retries on the server, checked against simple rules. [Hypothesis](https://hypothesis.readthedocs.io/en/latest/stateful.html) for Python, [fast-check](https://fast-check.dev/docs/advanced/model-based-testing/) for TypeScript |
| 10 | Race conditions | What if two things happen at once? | Have | Parallel answers, events and cards |
| 11 | Fault injection | What if the network or server fails halfway? | Have | Lost, refused and slow connections, lost Bluetooth packets, the server killed mid-question, the bridge started first |
| 12 | API fuzzing | Does strange input crash the server? | No | [Schemathesis](https://github.com/schemathesis/schemathesis), which needs an OpenAPI file first |
| 13 | Security | Can someone get in or trick it? | Part | Tokens, webhook secrets, untrusted text. Next: a [ZAP API scan](https://www.zaproxy.org/docs/docker/api-scan/) and hostile webhook text aimed at agents |
| 14 | Agent protocol | Does any MCP client work with us? | Part | A real client over both connection types. Next: the official [conformance suite](https://github.com/modelcontextprotocol/conformance), which calls itself unstable |
| 15 | Agent behaviour | Do real models use our tools well? | Part | 20 situations with a score, proven with scripted good and bad agents. Next: run real models, which needs an API key ([agents.md](agents.md)) |
| 16 | Accessibility | Can everyone use the web app? | No | [axe with Playwright](https://playwright.dev/docs/accessibility-testing), plus keyboard-only tests |
| 17 | Load | What happens with 1,000 webhooks at once? | No | [k6](https://grafana.com/docs/k6/latest/). Low priority with one user |
| 18 | Endurance | Does it still work after a week? | No | Hours of cards and restarts while watching memory and lost messages |
| 19 | Mutation | Would our tests notice a bug? | No | [Stryker](https://stryker-mutator.io/docs/stryker-js/tap-runner/) breaks the code on purpose and checks that a test fails |
| 20 | Document drift | Do the spec and the README match the code? | Have | `tests/test_spec.py` |
| 34 | Function coverage | Is there a function that no test runs? | Have | The server, agent tools, agents and web app fail under 95%. Last measured: 98%, 98%, 100% and 97%. The bridge is measured by hand: about 90%, and the rest is its window and start-up, which run in a separate process |

## What needs accounts

| # | Kind | The question it answers | How |
|---|---|---|---|
| 21 | Deployment smoke test | Does the live system answer? | One card and one question after each deploy |
| 22 | Cold start | What happens when Fly.io or Neon was asleep? | Wait 15 minutes, then send. Nothing may be lost or doubled |
| 23 | Database upgrade | Does old data survive a new version? | Run each schema change on a copy of the data first |
| 24 | Restore | Can we get the data back? | Restore a Neon backup and compare |

## What needs the glasses

Emulators can't settle battery or performance. Google says the same about [its own watch emulator](https://developer.android.com/training/wearables/get-started/emulator).

| # | Kind | The question it answers | How |
|---|---|---|---|
| 25 | Hardware in the loop | Does the real thing match the emulator? | Run the same glasses tests on real glasses connected to this PC |
| 26 | Power measurement | What does each state cost? | Log the battery over hours. For exact numbers, a [Nordic power profiler](https://docs.nordicsemi.com/bundle/ug_ppk2/page/UG/ppk/PPK_user_guide_Intro.html), which has a [community Python library](https://github.com/IRNAS/ppk2-api-python). It must be wired to the battery line, so not on your only pair |
| 27 | Bluetooth range and dropouts | What if the phone is in another room? | Walk away and come back, crowded places, two hosts competing |
| 28 | Firmware compatibility | Does a Brilliant update break us? | Rerun 25 and 26 on each firmware version |
| 29 | Heat and all-day wear | Is it comfortable for a full day? | Real days, with a log |

## What needs people

| # | Kind | The question it answers | How |
|---|---|---|---|
| 30 | Legibility | Can you read it in sun, in the dark, while walking? | Each brightness and text size in each place |
| 31 | Glance time | How long do your eyes leave the world? | Time from lighting up to understanding. This also sets `CARD_S` |
| 32 | Accidental presses | Do stray presses do anything bad? | A normal day, counting unwanted presses |
| 33 | Usefulness | Was that card worth it? | Rate each card, then tune the gate |

One finding to design for: in a [study of reading on smart glasses](https://link.springer.com/article/10.1007/s12652-018-1045-3), large text was read fastest both sitting and walking, and walking raised fatigue and mental workload. That supports short cards in large text, but larger text also lights more pixels, so 30 and 7 pull against each other.

## What the newest tests found

- **A real bug in the bridge.** When every receipt from the glasses got lost, it showed the question a second time and threw away the first answer. Fixed, with its own tests.
- **Two small bugs in the web app.** When the connection dropped, it showed the browser's own "Failed to fetch", and part of the warning stayed after the connection came back. Found by testing every button and failure message.
- **Weak tests.** The first random test for the glasses passed, but almost never reached an answer. We now break the code on purpose to check a new test: 11 planted bugs in the glasses script and 8 in the server were all caught.

A longer random run on the server: `$env:RANDOM_RUNS=2000; $env:RANDOM_SEED=5; node --test test/random.test.ts` in `server/`.

## What to build next

1. **Real models (15).** Run the 20 situations with DeepSeek and two others. Needs a key and costs cents.
2. **One schema for every server reply (3),** so our stand-in servers can't drift from the real one.
3. **Hostile text (13).** Webhook text that tries to give agents orders. One situation covers this so far.
4. **Deployment smoke test and cold start (21, 22).**

Then 25 and 26 as soon as the glasses arrive.
