# claude-haiku-5-5 on the MCP server, without Genie

Run on 2026-12-23. Each intent is one conversation, from the request to the placed order.
The model gets the tools and nothing else: no system prompt and no yes gate.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.7 | 3.0 s / 5.3 s | $0.0013 | $0.05 |
| Our own cases | 16/16 | 0 | 3.4 | 3.4 s / 6.5 s | $0.0016 | $0.02 |

89% of the input came from the prompt cache. Per conversation: 31,861 cache read, 4,114 cache write, 18 new, 1,105 output tokens.

## Failures

None in this run.
