# Genie on claude-sonnet-5-6, effort medium

Run on 2026-12-24. Each intent is one conversation, from the request to the placed order.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.6 | 3.1 s / 6.1 s | $0.0180 | $0.72 |
| Our own cases | 16/16 | 0 | 3.4 | 3.0 s / 6.5 s | $0.0149 | $0.24 |

91% of the input came from the prompt cache. Per conversation: 37,009 cache read, 3,433 cache write, 11 new, 483 output tokens.

## Failures

None in this run.
