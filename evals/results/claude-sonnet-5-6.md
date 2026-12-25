# Genie on claude-sonnet-5-6, effort medium

Run on 2026-12-25. Each intent is one conversation, from the request to the placed order.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.6 | 3.0 s / 5.9 s | $0.0184 | $0.74 |
| Our own cases | 16/16 | 0 | 3.4 | 2.6 s / 6.3 s | $0.0148 | $0.24 |

91% of the input came from the prompt cache. Per conversation: 37,578 cache read, 3,514 cache write, 11 new, 481 output tokens.

## Failures

None in this run.
