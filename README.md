# Pick ledger

A public, tamper-evident record of daily paper picks. Each day's picks are fingerprinted and published **before** that day's first game, and the picks are revealed **after** the games settle. Anyone can check that the revealed picks are exactly the ones committed in advance.

## How it works

1. **Commit.** Before the first game of a day (Pacific time date of the scheduled start), the day's picks are written as canonical JSON together with a random 32-byte salt and the previous day's fingerprint:

   ```
   fingerprint = SHA-256( canonical_json({ "v": 1, "day": D, "prev": P, "salt": S, "picks": [...] }) )
   ```

   Only `commits/YYYY-MM-DD.json` is published at this point. It holds the fingerprint, the previous fingerprint, the pick count and timestamps. It does not hold the picks or the salt.
2. **Chain.** Each day's `prev` is the previous published day's fingerprint. The first day uses 64 zeros. Changing any earlier day would change every later fingerprint.
3. **Reveal.** After every committed pick of that day has settled, `reveals/YYYY-MM-DD.json` publishes the salt, the picks and the results.
4. **Verify.** Recompute the fingerprint from the reveal and compare it with the commitment. Also check the git history: a commitment must have been added before the day's first game and never modified afterwards.

Canonical JSON means object keys sorted alphabetically, arrays kept in their given order, no whitespace, UTF-8.

## Pick fields

| Field | Meaning |
|---|---|
| `rule` | Identifier of the paper rule that made the pick |
| `sport` | League |
| `game_id` | Game identifier |
| `start` | Scheduled start (UTC) |
| `home`, `away` | Team names |
| `market` | `spread` or `total` |
| `side` | `home`, `away`, `over` or `under` |
| `line` | For spreads, the handicap of the picked team (for example `+4.5`); for totals, the total |
| `decided_at` | When the pick was logged (UTC), always before `start` |

Results give final scores (home and away) and `win`, `loss`, `push` or `void`. A spread pick wins when the picked team's score plus its line beats the opponent. A total pick wins when the combined score is above the line (over) or below it (under).

The committed set is every pick logged for that day at commit time. A pick logged after the commitment, if any, is not part of the record.

All picks are paper picks. Nothing here is a recommendation.

## Verify

```bash
git clone <this repository>
cd <repository>
node verify.mjs
```

Needs Node 18 or newer and git. Use `node verify.mjs --no-git` to check only the file contents.
