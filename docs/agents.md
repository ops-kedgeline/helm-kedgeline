# Compact, cheap agents

Researched 2026-12-23. Prices and model names change quickly, so check them again before relying on them. **No real model has run against our tools yet.** That needs an API key.

## Recommendation

1. **Agent:** our own loop, [agents/src/agent.ts](../agents/src/agent.ts). It is 64 lines, works with any model that offers the OpenAI chat format, and already uses our glasses tools.
2. **Model to try first:** DeepSeek V4.1 Flash. Its weights are open under the MIT licence, so many companies host it, most of them for less than DeepSeek charges.
3. **Where:** OpenRouter, with its privacy setting that skips hosts that train on your data. One key then reaches every model below, so they can be compared fairly.
4. **Decide with our own test,** not with price lists: 20 situations in [agents/evals/situations.ts](../agents/evals/situations.ts).

## Models

One task means: ask you something, act on the answer, report. With our tools that is 3 requests, about 5,500 tokens in and 250 out. This is an estimate from the size of the text, with the model's thinking turned off and no caching discount.

| Model | In / out per million tokens | 1,000 tasks | General ability score | Sees photos |
|---|---|---|---|---|
| Qwen3.7 Flash (Alibaba) | $0.03 / $0.13 | $0.20 | Not found | Yes |
| DeepSeek V4.1 Flash, hosted by Together | $0.06 / $0.24 | $0.39 | 38 | Yes |
| GPT-6 Luna (OpenAI) | $0.10 / $0.50 | $0.68 | 24 | Yes |
| Claude Haiku 5.5 (Anthropic) | $0.10 / $0.50 | $0.68 | 34 | Yes |
| DeepSeek V4.1 Flash, from DeepSeek, off-peak | $0.15 / $0.60 | $0.97 | 38 | Yes |
| Gemini 3.1 Flash-Lite (Google) | $0.25 / $1.50 | $1.75 | Not checked | Yes |
| DeepSeek V4.1 Flash, from DeepSeek, peak | $0.30 / $1.20 | $1.95 | 38 | Yes |

- **The scores** are the Artificial Analysis Intelligence Index, with thinking at its maximum. They say little about short tasks with thinking off, which is how we would run it.
- **Price hardly matters at this size.** 100 tasks a day costs between $0.60 and $6 a month on every row. Pick the model that behaves best.
- **Thinking changes the bill.** With thinking at its maximum, one benchmark task cost $0.97 on DeepSeek, $0.27 on Luna and $2.28 on Haiku, because they write very different amounts. Leave it off unless our test shows that it helps.
- **DeepSeek's peak hours** are 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday, except Chinese public holidays.
- **Hosts differ.** Some run a compressed version (marked fp4 on OpenRouter), which can behave a little differently.

## Privacy

| Route | What its terms say |
|---|---|
| DeepSeek directly | Personal data is stored in China. It may be used to train models, with a right to opt out |
| OpenAI, Anthropic | API data is not used for training by default |
| OpenRouter | You can block hosts that train on prompts, and hosts that keep any data |

Cards can hold names, mail and work details. For real data I would not use DeepSeek directly. The test situations are made up, so they are fine anywhere.

## Agent frameworks

| Project | Size and language | MCP | Good for us? |
|---|---|---|---|
| **Our own loop** | 64 lines, TypeScript | Through our tools | **Yes.** Same language as the server, nothing to keep up with |
| [Pi](https://github.com/earendil-works/pi) | Small core plus a large model library, TypeScript | Through extensions | Next step up, if we need long sessions or many providers. DeepSeek is built in |
| [OpenAI Agents SDK](https://github.com/openai/openai-agents-js) | Medium, TypeScript | Yes | If several agents must hand work to each other |
| [nanobot](https://github.com/HKUDS/nanobot) | Full personal agent, Python | Yes | If you want memory, schedules and chat apps ready-made. DeepSeek is built in |
| [smolagents](https://github.com/huggingface/smolagents) | Small, Python | Yes | Less: its agents write and run code, which needs a sandbox |
| [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent) | About 100 lines, Python | No, only a command line | For coding agents that report to the glasses |

## Extras from DeepSeek

- **Speech to text** at $0.116 an hour of audio, half that during the current offer. This could power "hold that thought".
- **Vision** in the same Flash model. This could power "look and ask".

## Run the test

Put a key in `agents/.env`, which is never committed: `OPENROUTER_API_KEY=...` or `DEEPSEEK_API_KEY=...`. Then, in this folder:

    npm run eval --prefix agents -- openrouter:deepseek/deepseek-v4.1-flash-1214 --times 3
    npm run eval --prefix agents -- openrouter:openai/gpt-6-luna --times 3
    npm run eval --prefix agents -- openrouter:anthropic/claude-haiku-5.5 --times 3

Each line should cost about 2 to 12 cents, by the estimate above. The report shows what went wrong, the time, the tokens and the cost. Run each situation at least 3 times, since models vary.

## Sources

- Prices: [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing), [OpenAI](https://developers.openai.com/api/docs/pricing), [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing), [Google](https://ai.google.dev/gemini-api/docs/pricing), [OpenRouter's hosts for DeepSeek](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1214)
- Scores: Artificial Analysis on [DeepSeek](https://artificialanalysis.ai/models/deepseek-v4-1-flash), [Luna](https://artificialanalysis.ai/models/gpt-6-luna) and [Haiku](https://artificialanalysis.ai/models/claude-haiku-5-5)
- Privacy: [DeepSeek](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html), [OpenAI](https://openai.com/policies/how-your-data-is-used-to-improve-model-performance/), [Anthropic](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training), [OpenRouter](https://openrouter.ai/docs/features/privacy-and-logging)
- Weights: [DeepSeek V4.1 Flash 1214](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214)
- Weak spot to watch: an April version of DeepSeek Flash finished only 60% of a [multi-step billing test](https://pydantic.dev/models/list/deepseek-v4-flash/billing_ops/). Two newer generations have come out since.
