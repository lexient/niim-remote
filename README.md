# niim-remote

Control your Niimbot label printer remotely.

An HTTP API and a small web page for printing labels over Bluetooth.

## Run

```sh
npm install
PRINTER=D110-XXXXXXXXXX npm start
```

Open `http://localhost:8740`. `profile.json` holds the label size and print settings. The defaults suit a D110 with 30 x 15 mm labels.
