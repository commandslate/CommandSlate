PORTS. Each repo's checkout on this thread has its own ports, so this thread's
dev servers do not clash with another thread's:
{{lines}}
Everything started in one of these checkouts already has `COMMANDSLATE_PORT`
(that repo's first port), `COMMANDSLATE_PORTS` (all of them) and, for each
repo above, `COMMANDSLATE_PORT_<REPO>` and `COMMANDSLATE_URL_<REPO>`, plus
`PORT`, `ASPNETCORE_URLS`, `ROCKET_PORT` and `SERVER_PORT` where those are not
already set.
Start a repo's dev server on its own port (`--port $COMMANDSLATE_PORT` for a
server that ignores `PORT`, such as Vite; `$env:COMMANDSLATE_PORT` in
PowerShell), and point a frontend at this thread's backend through these
variables, never the main checkout's usual port. The ports are assigned, not
running: read the server's output for the address it actually took before
you test against it.
