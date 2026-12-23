# A ZeroStarter stack for a tester or worker

Reference for a tester or worker driving a ZeroStarter PR: how its stack starts on 127.0.0.1 alone, how the check reads it, and how it stops.
`new-tester.md` holds the two start lines and the check's call; this file holds the rest.

## Start

- Start each app as a background task of its own, through portless with a state folder of your own: `PORTLESS_HTTPS=0 PORTLESS_PORT=<port> PORTLESS_SYNC_HOSTS=0 PORTLESS_STATE_DIR=<state-dir>` on both lines, `<state-dir>` the 700 folder `mktemp -d` makes under `$TMPDIR`, since portless refuses a state folder under `~/.playground`, whose 775 folders other users can replace.
- Pick `<port>` free by `lsof -nP -iTCP:<port> -sTCP:LISTEN`, never 3000 or 4000, since those are the apps' default ports, which another stack may hold.
- Never count on your state folder to move the port of ZeroStarter's root `dev` script, which pins `PORTLESS_PORT=1355`, so two stacks started through it collide there.
- Start the API and the web by `new-tester.md`'s lines, since the root `bun run dev` binds both apps on `*`: turbo's strict env mode drops `BUN_OPTIONS`, and `next dev` ignores portless's `HOST`.
- Write `BUN_OPTIONS=--preload=<path>` in the `=` form, since the spaced form makes `bun run` print its usage and exit; `bun test` takes `--preload <path>` as its own flag.
- In a fresh clone, run `~/.playground/ops/run-slot.sh <your name> -- env NODE_ENV=production SKIP_ENV_VALIDATION=true <clone>/node_modules/.bin/turbo run build --filter='./packages/*' --cwd=<clone>` once before any app starts, since until the shared packages are built the API's `tsdown --watch` cannot resolve `@packages/auth` and the web's `dev:app` fails with "Cannot find module '@packages/config/site'".
- Run a docs-only drive's web as `bun --cwd=<clone>/web/next run dev:app -H 127.0.0.1 -p <port>`, with no proxy, API, database or container. In a fresh clone, first copy `.env.example` to `.env` and set `NEXT_PUBLIC_APP_URL` to `http://127.0.0.1:<port>`, since `dev:app` makes no `.env` and exits with "Invalid environment variables" without one.
- Bind a compose stack to loopback through an override file outside the clone: `ports: !override ["127.0.0.1:<port>:4000"]`, and the same for 3000.
- Give the stack a Postgres container of its own on loopback, `docker run -d --name <name>-db -e POSTGRES_PASSWORD=<pw> -p 127.0.0.1::5432 postgres:alpine`, and read `docker port <name>-db 5432` after every start into `.env`'s `POSTGRES_URL`, since `docker start` gives a stopped container a new host port.

## Check

- Run `bun <main checkout>/packages/scripts/src/loopback-check.ts --state-dir <state-dir>` before every drive and after every restart, adding `--pid <n>` for an app started outside portless; on Linux it also reads `ss -ltnp` for every one of the stack's pids, and refuses, naming `ss`, when `ss` is missing and `lsof` printed nothing for one.
- It prints the state folder it read and each listener of the stack's own processes, and signals none of them.
- Exit 0: drive. Exit 1: stop the drive, and restart the named app on 127.0.0.1 until the check passes. Exit 2: the stack is not up.
- Sign the agent in from a page on the stack's web origin: submit a form that POSTs to `<api>/api/agents/sign-in-as`, then `wait --url "**/dashboard"`, on a dev stack and a production build alike (a production stack on plain `http://localhost:<port>` needs no portless). A cross-origin `fetch()` POST fails on the route's 302, and a proxy on another port is no trusted origin.

## Stop

- End each app with `TaskStop` on its background task; the proxy outlives it.
- After both stacks stop, stop a proxy by the pid in `<state-dir>/proxy.pid`, only when your own `PORTLESS_STATE_DIR` started it, since the shared proxy routes every worktree and the live dashboard, and on one PR's run the proxy outlived both stacks.
- Remove your container with `docker rm -fv <name>-db`.
