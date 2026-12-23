# claude-haiku-5-5 on the MCP server, without Genie

Run on 2026-12-23. Each intent is one conversation, from the request to the placed order.
The model gets the tools and nothing else: no system prompt and no yes gate.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.8 | 3.2 s / 5.6 s | $0.0014 | $0.06 |
| Our own traps | 5/5 | 0 | 4.0 | 2.9 s / 5.3 s | $0.0014 | $0.01 |

91% of the input came from the prompt cache. Per conversation: 34,513 cache read, 3,519 cache write, 19 new, 1,172 output tokens.

## Failures

None in this run.
