# Anonymous usage count: rules and shared vectors

These are the rules every PhysiMind client follows to count devices in use, and the server's checks. The web client (`src/client/count.ts`) implements them. A native client ports the same rules and must pass `vectors.json`.

## What a device keeps

Keep it in the device's own storage. It never goes into the health database, a backup or sync, and clearing data deletes it.

| Field | Meaning |
| --- | --- |
| `enabled` | The person's choice; `null` when they never chose |
| `first` | Date of the first check-in the server took |
| `month` | `YYYY-MM` of the latest check-in the server took |
| `reported` | Dates checked in, kept for 31 days |
| `pending` | Dates used but not yet sent, kept for 30 days |
| `last` | The body last sent, shown to the person as sent |

## When to check in

- Check in once a day: on the first use of each local calendar day, after the app has started and is idle. Also check in when the device comes back online or into view.
- Counting is on when `enabled` is `true`. When `enabled` is `null`, it is on unless the browser sends Global Privacy Control.
- Turning counting off forgets `pending`.
- Checks from several tabs or windows go through one lock (`physimind:count`), so a day is sent once.
- Before sending days that waited, wait a random 0–60 s.
- Send only from the production app and the preview site. Local and test builds never send.
- When storage doesn't last past the session, don't send.

## What to send

`planCount`: take `pending` plus today, keep the dates 0–30 days old that are not in `reported`, and sort them oldest first. For each date send one item:

| Field | Value |
| --- | --- |
| `date` | `YYYY-MM-DD`, local |
| `new` | `1` only for the device's first date, while `first` is still unset |
| `month` | `1` when its month differs from `month`, or from the previous item's |
| `age` | Days since `first` (or since the first date in this batch): `0`, `1-7`, `8-30`, `31-90`, `91+` |
| `platform` | `ios-pwa`, `ios-web`, `android-pwa`, `android-web` or `desktop` |
| `v` | App version |

No other field, ever: no ID, no account, no health data.

Keep the dates as `pending` before sending. Once the server answers 2xx, set `first`, `month` and `reported`, empty `pending` and store the body as `last`. A failure is silent; the dates wait for the next try.

## The request

`POST /h/1/count` on the health backend, with body `{"items":[…]}` (at most 31 items).

- `Content-Type: text/plain;charset=UTF-8`, so it is a simple request with no preflight.
- No credentials or cookies, `keepalive`.

The server always answers `204`. It drops any item that doesn't pass every check:

- exactly the six fields above, with the values listed;
- `date` from today − 31 days to today + 1 day;
- `v` matches `^\d{1,3}\.\d{1,3}\.\d{1,4}$`.

For each item it keeps, it adds to one daily total keyed by `(date, platform, version, age)`: `active` + 1, `month_first` + `month`, `new` + `new`. It keeps nothing else, and no address.

## Vectors

`vectors.json`:

- `plan`: a kept state and a day, with the items `planCount` must produce (platform `desktop`, version `0.1.45`).
- `server.accepted` and `server.dropped`: single items checked against `server.today`.
