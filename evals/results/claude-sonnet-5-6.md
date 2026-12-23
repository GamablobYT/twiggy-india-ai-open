# Genie on claude-sonnet-5-6, effort medium

Run on 2026-12-23. Each intent is one conversation, from the request to the placed order.
The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 40/40 | 0 | 3.6 | 3.3 s / 6.2 s | $0.0181 | $0.72 |
| Our own cases | 16/16 | 0 | 3.4 | 3.0 s / 6.5 s | $0.0146 | $0.23 |

91% of the input came from the prompt cache. Per conversation: 36,893 cache read, 3,460 cache write, 12 new, 472 output tokens.

## Failures

None in this run.
