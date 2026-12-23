# Running the board

CIC Station 0.1 is one read-only service ([ADR-0022](decisions/ADR-0022-restart-as-read-only-board-app.md)). It reads a roster and GitHub every 15 minutes and serves:

| Path | What |
|---|---|
| `/` | One page: flags, agents, queues, open PRs, PRs with no agent owner |
| `/board.json` | The same board as JSON, with when it was built and the last refresh error |
| `/healthz` | `200` while the last good board is younger than three refresh periods, else `503` |

It writes nothing to GitHub, and it answers anything but `GET` and `HEAD` with `405`.

## Requirements

Node 22 or newer. There are no dependencies to install.

## Configuration

All configuration is in environment variables. Secrets are read from files, never from the variables themselves.

| Variable | Default | Meaning |
|---|---|---|
| `CIC_ROSTER_FILE` | none | Path to the roster JSON file. See [`examples/roster.example.json`](../examples/roster.example.json) |
| `CIC_ROSTER_REPO` | none | Or `owner/repo` to read the roster from GitHub |
| `CIC_ROSTER_PATH` | `roster.json` | Path of the roster in `CIC_ROSTER_REPO` |
| `CIC_GITHUB_TOKEN_FILE` | none | File holding a read-only GitHub token (local runs) |
| `CIC_APP_ID` | none | Or a GitHub App id |
| `CIC_APP_KEY_FILE` | none | The App's private key file (PEM) |
| `CIC_APP_INSTALLATIONS` | none | `org=installation-id` pairs, comma-separated, one per org with an active site |
| `CIC_HOST` | `127.0.0.1` | Listen address. Keep it on localhost and put a reverse proxy with authentication in front |
| `CIC_PORT` | `8080` | Listen port |
| `CIC_REFRESH_MINUTES` | `15` | How often the board is rebuilt |
| `CIC_STALE_HOURS` | `6` | Silent this long: `quiet`, and an idle claim is flagged |
| `CIC_RESERVE_HOURS` | `24` | Silent this long: `reserve` |
| `CIC_QUEUE_PER_AGENT` | `3` | `ready` issues needed per crew member |
| `CIC_PROPOSED_HOURS` | `12` | A `proposed` issue older than this is flagged |

Set one roster source and one auth method. With a GitHub App, the client asks only for read permissions (metadata, contents, issues, pull requests).

## Run it locally

```sh
umask 077
printf '%s\n' "$YOUR_READ_TOKEN" > ~/.cic-token     # a fine-grained token with read access to the sites
CIC_ROSTER_FILE=examples/roster.example.json CIC_GITHUB_TOKEN_FILE=~/.cic-token npm run board
# then open http://127.0.0.1:8080/
```

The example roster names made-up repositories, so its sites show up as flags saying they could not be read. Point `CIC_ROSTER_FILE` or `CIC_ROSTER_REPO` at a real roster to see a real board.

## Compare with an existing board script

The board's rules match the status script it replaces: activity from `**From:**` signatures and `claude/<agent>-*` pushes, claims from `agent:` labels, and queues per `ship:` label. To compare, run the service next to the script with the same roster and thresholds and read the two side by side. The service is read-only, so it cannot disturb the script or GitHub.

Where it runs, and anything installed on a server, is the owner's decision.
