# Genie on claude-sonnet-5-6, effort medium

Run on 2026-12-23. Each intent is one conversation, from the request to the placed order.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.6 | 2.9 s / 5.8 s | $0.0179 | $0.72 |
| Our own traps | 5/5 | 0 | 4.2 | 2.9 s / 5.3 s | $0.0172 | $0.09 |

91% of the input came from the prompt cache. Per conversation: 36,470 cache read, 3,631 cache write, 12 new, 505 output tokens.

## Failures

None in this run.
