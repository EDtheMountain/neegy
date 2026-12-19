# Neegy live data — rescued from Hostinger

Drop `players.json`, `sessions.json` and `payments.json` in this folder.

This is the default `DATA_DIR` (see `server/store.mjs`), so running the server
locally with no `DATA_DIR` set picks these up automatically.

`.gitignore` already excludes `server/data/*.json`, so these stay out of git —
which is correct. They contain player identities and Solana payment records.

## Where they came from

Live production server, pulled before neegy.life was removed from Hostinger.

    /home/u932119236/domains/chocolate-gull-388433.hostingersite.com/neegy-data/

Note the path: the data was deliberately parked under a *different* domain's
folder, outside `hbuilds/`, which is why it survived every redeploy.
`chocolate-gull-388433.hostingersite.com` is no longer a registered website —
only the folder remained.

State at rescue (from the Node runtime log, 2026-09-24T00:32Z):
**9 players, 5 sessions.**

## Environment variables the server needs

The deployed app had 7. The local `.env` only has the first two, so the rest
must be recovered from hPanel BEFORE the site is deleted, or regenerated:

| Variable | In local .env? | Notes |
|---|---|---|
| `TREASURY_ADDRESS` | yes | Solana treasury, `2HEsBX...rCnn` (mainnet-beta) |
| `SOLANA_CLUSTER` | yes | `mainnet-beta` |
| `X_CONSUMER_KEY` | **no** | X/Twitter API — regenerate from the X developer portal if lost |
| `X_CONSUMER_SECRET` | **no** | as above |
| `ADMIN_TOKEN` | **no** | gates `/api/admin/grant`; self-chosen, pick a new one |
| `DATA_DIR` | **no** | path above; set it again on any future host |
| `PORT` | **no** | platform-assigned |

## If this is ever redeployed

**Not on shared hosting.** It runs 9 always-on rooms and a persistent WebSocket
server; on Hostinger it crash-looped, and each failed start left an orphaned
process until the account hit its 120-process ceiling and took the other sites
down with it. Use a VPS.

And whatever the host: **set `DATA_DIR` to a path outside the build tree.**
`store.mjs` warns about this at startup for a reason.
