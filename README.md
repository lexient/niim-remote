# niim-remote

Control your Niimbot label printer remotely.

An HTTP API, a small web page and an MCP server for printing labels over Bluetooth, with previews that show how a label will come out.

## Run

Needs a Linux host with BlueZ and Docker.

```sh
cp .env.example .env
docker compose up -d --build
```

Open `http://localhost:8740`.

## Settings

| Variable | Default | |
|---|---|---|
| `PRINTER` | first printer found | Bluetooth name or MAC address |
| `PORT` | `8740` | |
| `DBUS_DIR` | `/run/dbus` | directory holding the host's system bus socket |
| `RUN_AS` | `0:0` | user and group for the container |
| `IDLE_DISCONNECT_S` | `120` | disconnect after this many idle seconds |
| `KEEPALIVE_MIN` | `0` | connect briefly after this many idle minutes so the printer doesn't switch off |

`profile.json` holds the label size and print settings. The defaults suit a D110 with 30 x 15 mm labels.

## API

```sh
curl -d "Hello" http://localhost:8740/print
curl "http://localhost:8740/preview?text=Hello&realistic=1" -o preview.png
curl --data-binary @label.svg -H "Content-Type: image/svg+xml" http://localhost:8740/print
```

`GET /api` lists every endpoint.

## MCP

```sh
claude mcp add --transport http niimbot http://localhost:8740/mcp
```

Tools: `preview`, `print`, `printer_status`. Labels can be plain text, an image, or an SVG layout with Lucide icons.

## Licence

Lucide icons are under the ISC licence, see `assets/LUCIDE-LICENSE`.
