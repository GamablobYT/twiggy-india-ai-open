# Genie on claude-sonnet-5-6, effort medium

Run on 2026-12-23. Each intent is one conversation, from the request to the placed order.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.6 | 3.1 s / 5.9 s | $0.0201 | $0.80 |
| Our own traps | 5/5 | 0 | 4.0 | 3.1 s / 6.2 s | $0.0165 | $0.08 |

89% of the input came from the prompt cache. Per conversation: 35,830 cache read, 4,396 cache write, 12 new, 508 output tokens.

## Failures

None in this run.
