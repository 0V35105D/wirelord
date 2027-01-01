# Wirelord

A patch bay for OBS. It wires outputs (text, images, sounds, videos, web pages) into the OBS sources that show them.

![The Wirelord page. Outputs on the left are wired to OBS sources on the right.](docs/screenshot.png)

Change what is on stream from one page, without opening each source in OBS. Type it yourself, or let another app send it.

It runs on your own computer, for Linux. Windows is planned.

## Install

You need OBS 28 or newer, and [Node](https://nodejs.org) 22 or newer. To see which Node you have, run `node --version`.

1. Download the source code zip from the [latest release](https://github.com/0V35105D/wirelord/releases/latest).
2. Unzip it and rename the folder to `wirelord` in your home folder.
3. In OBS, open Tools > WebSocket Server Settings, turn on Enable WebSocket server, and press Apply. You only do this once.
4. Start Wirelord:

   ```bash
   node ~/wirelord/server.mjs
   ```

5. Open http://127.0.0.1:4460. To keep it inside OBS, add that address under Docks > Custom Browser Docks.

There is nothing else to install. Wirelord reads the port and password from OBS's own settings file, whether OBS is installed normally or as a Flatpak.

The Choose… buttons open a file window with kdialog or zenity. Without either, paste the full path.

## Make your first wire

1. At the top, leave the type on Text, type a name and press Add output.
2. Type what it should say and press Apply.
3. Drag from the circle on your output to the circle on a text source. The source shows your text at once, on stream too if its scene is live.

If the right side is empty, OBS has no text, image, media or browser sources yet.

## Start it with your computer

Save this as `~/.config/systemd/user/wirelord.service`:

```ini
[Unit]
Description=Wirelord

[Service]
ExecStart=/usr/bin/env node %h/wirelord/server.mjs
Restart=on-failure

[Install]
WantedBy=default.target
```

Then run:

```bash
systemctl --user daemon-reload
systemctl --user enable --now wirelord
```

If it does not start, `journalctl --user -u wirelord` says why. When it cannot find Node, put the full path from `command -v node` in place of `/usr/bin/env node`.

## Update or remove it

To update, replace the `wirelord` folder with the new one and start it again. With the service above, run `systemctl --user restart wirelord`. Your outputs, wires and looks are kept somewhere else, so they stay.

To remove it, stop it and delete the `wirelord` folder. Your data is in `~/.local/share/wirelord`. Delete that too if you do not want it back. If you made the service, run `systemctl --user disable --now wirelord` first and delete its file.

## How it behaves

- Drag from an output to an input. One output can feed many inputs. An input holds one wire, and a new one replaces it.
- Pull a wire out at the input end to unplug it. The input goes blank on stream. Drop it on another input to move it.
- Typing stays private until Enter or Apply. Shift+Enter adds a line. Wires act at once.
- Inputs come from OBS: text, image, media and browser sources. Media sources count as sound or video by the file they hold.
- An input that was never wired keeps whatever OBS has.
- Each type has its own order menu, for both columns. The usual order is creation order for outputs and scene order for inputs. An input counts as changed when what it shows changes. Each browser remembers its own choice.
- Everything you make is kept in `~/.local/share/wirelord`, away from the app, so updating the app does not touch it. Outputs and wires are in `state.json` there, and looks are in the `looks` folder.

## Change how the page looks

Press Look to pick a look, or change its colors, fonts, size and spacing. This restyles the page only, never the stream. Changes show in that window alone until Save, which then updates every open window and dock.

- Each look is one `.json` file in `~/.local/share/wirelord/looks`, and the list shows only what is in there. The looks that come with the app are copied there on the first start. Share a look by sending its file. Remove one by deleting its file.
- The folder is read each time the panel opens, so a new file needs no restart.
- Saving under a new name makes a new file. Saving under a name that exists replaces that file, after asking.
- A font has to be installed on the computer. Without it, the page uses a system font.
- `state.json` remembers which file is in use. If it goes missing, the page uses a basic look.

## Feed it from another app

Create an output, or update it, with one request. Wired inputs change at once.

```bash
curl -X PUT http://127.0.0.1:4460/api/outputs/last-commit \
  -H 'content-type: application/json' \
  -d '{"type":"text","name":"Last commit","app":"Git helper","value":"Fix the jump"}'
```

- The id in the address uses lowercase letters, numbers and dashes.
- `type` is `text`, `image`, `sound`, `video` or `web`. It defaults to `text` and cannot change later.
- `value` is the text, the full path of a file, or a web address.
- `app` marks the output as automatic, so the page shows it without an edit box.
- Later updates only need `value`.

Anything an app sends to a wired output goes live immediately.

Only programs on your computer can reach Wirelord, and other websites are refused. There is no password, so any program on the computer can change what is on stream. On a computer you share, that includes programs other people run.

## Settings

Set these in the environment when starting it:

- `WIRELORD_PORT`: the port to use instead of 4460.
- `WIRELORD_DATA`: the folder to use instead of `~/.local/share/wirelord`.

## Check it

```bash
node --test test.mjs
```

The tests need Node 22.2 or newer.

## License

[MIT](LICENSE).

Wirelord is an independent project. It is not affiliated with or endorsed by OBS, Twitch, YouTube or Kick. Their names only say which colors a look uses or what Wirelord works with.
