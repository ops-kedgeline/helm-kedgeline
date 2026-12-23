# How Noa works, and what we can learn

Researched 2026-12-23 by reading the source of [noa-app](https://github.com/brilliantlabsAR/noa-app) (version 1.0.3, Apache 2.0) and the older [noa-assistant](https://github.com/brilliantlabsAR/noa-assistant) (2024). Nothing here was run. This is input for ideas, not a plan to copy Noa.

## What is open

| Part | Open? |
|---|---|
| The phone app: Bluetooth, voice handling, mini-apps, the script on the glasses | Yes |
| The agent: its prompt, model, memory and web search | **No.** The app talks to Brilliant's own server, which "is not included" and has no public access |
| The 2024 assistant for the older Frame glasses | Yes, prompt and tools included. It shows the earlier design, not today's |

So we can see everything the agent is told and may do, but not how it decides.

## What happens when you talk to it

1. **Rest.** After about 15 seconds of silence the glasses go to standby. A sound, or the button, wakes them.
2. **Wake.** The phone, not the cloud, listens for "Hey Noa". It then compares the voice with the owner's, so another person can't start it.
3. **Listen.** The phone decides when you have finished. A sentence that ends in "to" or "could you" is not finished, so it waits a little longer.
4. **Think.** The words, or the sound on phones without the right chip, go to the agent on Brilliant's server. The app also sends location, and a photo every 30 seconds in a conversation and every 60 seconds otherwise.
5. **Act.** The agent can call five things on the phone: take a photo, show text, build a mini-app, list mini-apps, run a mini-app. Other work, such as search and memory, happens on the server.
6. **Answer.** Spoken, and shown on the glasses. You can follow up without the wake word, and only the owner's voice can interrupt.

**Mini-apps** are lists of steps without branches or loops: show, take a photo, record, ask the AI, call an API, wait for a webhook. One step, "Agent", sends a message to an agent of your own.

## Compared with Helm

| | Noa | Helm |
|---|---|---|
| Who starts | You, by speaking | Your agents, when they need you |
| Which agent | Brilliant's. You can bring your own OpenAI or Gemini voice key, and call another agent from a mini-app | Any, through MCP or a webhook |
| Answering | Voice | One button. Only a long press approves |
| What may interrupt you | Settings per kind of notification | The gate: rules, quiet hours, hourly limit |
| At rest | Listens for sound | Dark and asleep, microphone off |
| Photos | On a timer while in use | Only on request |

They solve different problems. Noa is an assistant you talk to; Helm is how your agents reach you.

## Worth borrowing

| Idea | For | Why |
|---|---|---|
| Say at once that a photo is impossible | `take_photo` (A2) | Their agent otherwise waits 10 seconds for a picture that never comes |
| Show what the agent is doing, such as "Searching" | Talk to any agent (A3) | A silent pause looks broken |
| Decide on the phone or server when a sentence is finished, by its last words | Hold that thought (C1) | Cheap, and cuts people off less often |
| Check that the voice is the owner's | Any voice answer | A stranger must never approve anything |
| Skip a photo that looks like the last one | Look and ask (B1) | Saves model cost |
| Never retry a half-sent Bluetooth message without clearing it first | The bridge and the iPhone app | They had to add a guard for this on the glasses |
| Their Bluetooth code for iPhone | The iPhone app | Solves reconnecting and staying alive in the background. Apache 2.0 lets us reuse it with credit |
| Test questions that tempt the model to skip the photo | `agents/` | The 2024 project has such a set |

## Where we should differ

- **No microphone at rest, and no photo timer.** Both go against [battery-rules.md](battery-rules.md). A press starts listening.
- **Helm stays open to any agent.** In Noa, another agent is a step in a mini-app, not the one you talk to.
- **Branches and conditions belong on the server.** That is what Noa's mini-apps lack (E1).

## An experiment for when the glasses arrive

A Noa mini-app can wait for a webhook and show what arrives, and it can call an API. That may let Helm show cards through Noa **before we write an iPhone app**, and let a mini-app send something to a Helm webhook.

Known limits: the glasses accept one connection, so Noa would replace our bridge. The mini-app stops after 10 minutes without a webhook. There is no step for choosing an answer, so it suits cards, not questions. It also needs a Noa account, and card text passes through Brilliant's server.
