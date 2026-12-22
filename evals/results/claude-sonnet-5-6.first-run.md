# Genie on claude-sonnet-5-6, effort medium

Run on 2026-12-23. Each intent is one conversation, from the request to the placed order.

| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |
|---|---|---|---|---|---|---|
| From the brief | 39/40 | 2 | 3.9 | 3.2 s / 8.4 s | $0.0213 | $0.85 |
| Our own traps | 5/5 | 0 | 4.0 | 3.2 s / 7.2 s | $0.0273 | $0.14 |

## Failures

- **34** "a dessert under 150": Preview costs ₹272, over ₹150; Order costs ₹272, over ₹150
