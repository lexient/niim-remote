# niim-remote

Control your Niimbot label printer remotely. HTTP API, web page and MCP server, over BlueZ.

<img src="docs/labels.jpg" width="49%"> <img src="docs/printing.gif" width="49%">

> "Print a label for each of the seeds I ordered online, including today's date and generated images for each"

Needs Linux with BlueZ, and Docker or Node 22+. `profile.json` is set up for a D110 with 30 x 15 mm labels.

## Setup

Turn the printer on and close the Niimbot app (one connection at a time). No pairing needed.

```sh
git clone https://github.com/lexient/niim-remote.git
cd niim-remote
cp .env.example .env
docker compose up -d --build
curl http://localhost:8740/status
```

Then open `http://<server>:8740`.

## Settings

| Variable | Default | |
|---|---|---|
| `PRINTER` | first found | name or address |
| `PORT` | `8740` | |
| `IDLE_DISCONNECT_S` | `120` | |
| `KEEPALIVE_MIN` | `0` (off) | ping the printer so it doesn't sleep |
| `MAX_COPIES` | `20` | |
| `DBUS_DIR` | `/run/dbus` | host dir with `system_bus_socket` |
| `RUN_AS` | `0:0` | needs access to BlueZ |

No auth. Cross-origin requests are refused.

## Profile

`print_task` is the niimbluelib task (`D110`, `B1`, `D11_V1`, `B21_V1`, `B21_L2B`, `D110M_V4`, `H1S`). Sizes are in dots. Tune margins with:

```sh
curl -X POST http://localhost:8740/print/proof
```

## API

```sh
curl -d "Hello" http://localhost:8740/print
curl -d $'Two\nlines' 'http://localhost:8740/print?border=1&copies=2'
curl --data-binary @logo.png -H 'Content-Type: image/png' http://localhost:8740/print
curl --data-binary @label.svg -H 'Content-Type: image/svg+xml' http://localhost:8740/print
curl 'http://localhost:8740/preview?text=Hello&realistic=1' -o preview.png
```

`GET /api` lists routes and fields. SVG uses `viewBox="0 0 240 96"`, `<icon name="carrot" x y size/>` for [Lucide](https://lucide.dev) icons, and fonts `Sans`, `Serif`, `Mono`, `Condensed`.

## MCP

```sh
claude mcp add --transport http niimbot http://<server>:8740/mcp
```

## Development

```sh
npm test
npm run lint
npm run test:live http://<server>:8740
npm run icons
```

## Licence

MIT. Lucide icons are ISC.
