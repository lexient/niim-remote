# niim-remote

Control your Niimbot label printer remotely.

An HTTP API, a small web page and an MCP server for printing labels over Bluetooth, with previews that show how a label will come out.

## What you need

- A Linux machine with Bluetooth and BlueZ (`bluetoothctl` should work).
- Docker with the Compose plugin, or Node.js 22 or later.
- A Niimbot printer. The bundled `profile.json` suits a D110 with 30 x 15 mm labels; other models need their own profile.

Docker Desktop on macOS or Windows won't work: the server uses the host's BlueZ over the D-Bus system bus.

## Setup

1. Switch the printer on and disconnect it from the Niimbot phone app (it takes one connection at a time). You don't need to pair it.

2. Configure:

   ```sh
   git clone https://github.com/lexient/niim-remote.git
   cd niim-remote
   cp .env.example .env
   ```

   Leaving `PRINTER` empty uses the first nearby device whose name looks like a Niimbot model (`D110-...`, `B1-...`). Set it to the printer's name or address if you have more than one; `bluetoothctl scan on` lists them.

3. Start it:

   ```sh
   docker compose up -d --build
   ```

4. Check it:

   ```sh
   curl http://localhost:8740/health   # server only
   curl http://localhost:8740/status   # connects to the printer
   ```

   Then open `http://<server>:8740` in a browser, type a label and press Print.

## Settings

Set these in `.env`, then run `docker compose up -d` again.

| Variable | Default | |
|---|---|---|
| `PRINTER` | first printer found | Bluetooth name or address |
| `PORT` | `8740` | port on the host |
| `IDLE_DISCONNECT_S` | `120` | disconnect after this many idle seconds, so the phone app can connect |
| `KEEPALIVE_MIN` | `0` (off) | contact the printer after this many idle minutes so it doesn't switch itself off |
| `MAX_COPIES` | `20` | most copies one request may print |
| `DBUS_DIR` | `/run/dbus` | host directory holding the system bus socket |
| `RUN_AS` | `0:0` | container user; must be allowed to use BlueZ over D-Bus (often the `bluetooth` group) |

The container drops all Linux capabilities and has a read-only file system.

There is no login: anyone who can reach the port can print. Browsers on other sites can't, because requests from another origin are refused.

## Label profile

`profile.json` describes the label and is checked at startup. It's built into the image, so rebuild after changing it (or point `PROFILE` at another file).

| Field | |
|---|---|
| `print_task` | protocol variant in [niimbluelib](https://github.com/MultiMote/niimbluelib): `D110`, `B1`, `D11_V1`, `B21_V1`, `B21_L2B`, `D110M_V4` or `H1S` |
| `density` | print darkness; the maximum depends on the model |
| `dots_per_mm` | print resolution: 8 for 203 dpi models, 11.8 for 300 dpi |
| `label_mm` | label length and width |
| `image_px` | image sent to the printer, in dots, length first |
| `offset_px` | shifts the print along the label |
| `end_margin_px`, `top_margin_px`, `bottom_margin_px` | space kept clear at the edges |
| `print_direction` | `left` or `top`, how the image is rotated for the printer |
| `sticker_px`, `tab_px` | sticker shape, used by the realistic preview |

To line up a new label size, print the calibration label, adjust the offset and margins, rebuild and repeat:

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

A label is one of `text`, `svg` or `image` (base64), plus `border`, `bold` and `copies`. Send them as JSON, or send the label as the body and the rest in the query string. `GET /api` lists every route and field.

SVG is drawn on the printer's dot grid, so `viewBox="0 0 240 96"` covers the whole label. `<icon name="carrot" x="24" y="4" size="32"/>` places a [Lucide](https://lucide.dev) icon, and `font-family` can be `Sans`, `Serif`, `Mono` or `Condensed`.

## MCP

The MCP server is at `/mcp` (Streamable HTTP). For Claude Code:

```sh
claude mcp add --transport http niimbot http://<server>:8740/mcp
```

Tools: `preview`, `print` and `printer_status`. The server's instructions explain the label size, the SVG grid, fonts and icons to the model.

## Running without Docker

```sh
npm ci
node --env-file=.env src/main.js
```

Install the Liberation fonts (`fonts-liberation2` and `fonts-liberation` on Debian) so text matches the Docker image. `HOST` sets the listen address. The user needs access to BlueZ over D-Bus.

## Troubleshooting

`docker compose logs -f` shows every request, connection and error.

- **"No printer found"**: the printer is off, out of range, asleep or connected to a phone. If it still isn't found, set `PRINTER`.
- **"Bluetooth adapter is powered off"**: run `bluetoothctl power on`, or `rfkill unblock bluetooth`.
- **Connecting times out**: switch the printer off and on, or run `bluetoothctl disconnect <address>`.
- **D-Bus errors**: check `systemctl status bluetooth` and that the socket is in `DBUS_DIR`. "Access denied" means `RUN_AS` isn't allowed to use BlueZ.
- **Print shifted, cut off or faint**: adjust `profile.json`. If nothing prints, `print_task` may not match your model.

## Development

```sh
npm test                               # unit tests, no printer needed
npm run lint
npm run test:live http://<server>:8740 # checks a running server; add "print" to print 3 labels
npm run icons                          # rebuild assets/lucide.json from lucide-static
```

The Bluetooth client is tested against BlueZ faked in memory, replaying packets recorded from a D110 (`test/fixtures/d110.dump`, serial numbers replaced), so run `npm test` after upgrading niimbluelib.

`package.json` overrides two packages pulled in by `dbus-next`: `usocket` is replaced by a stub, because `dbus-next` falls back to plain sockets without it and the native build is not needed, and `xml2js` is raised to 0.6 for a security fix.

## Licence

MIT. Lucide icons are ISC, see `assets/LUCIDE-LICENSE`.
