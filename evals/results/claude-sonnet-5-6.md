# Genie on claude-sonnet-5-6, effort medium

Run on 2026-12-27. Each intent is one conversation, from the request to the placed order.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.6 | 3.3 s / 6.5 s | $0.0203 | $0.81 |
| Our own cases | 16/16 | 0 | 3.4 | 2.9 s / 5.7 s | $0.0146 | $0.23 |

90% of the input came from the prompt cache. Per conversation: 37,554 cache read, 4,058 cache write, 12 new, 477 output tokens.

## Failures

None in this run.
