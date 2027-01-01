# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who stream with OBS. Setup and wording must make sense to someone who has never seen the code.

They use it in three situations:

- **Live, mid-stream:** quick changes while on air, with split attention and viewers who see every mistake.
- **Before going live:** setting text, media and wires while preparing the stream.
- **Rarely, when apps feed it:** other apps push the values, and the page is opened only to check or rewire.

## Product Purpose

Wires outputs (text, images, sounds, videos, web pages) into the OBS sources that show them, so what is on stream can be changed from one page without editing each source in OBS. It succeeds when the right thing is on stream and nothing got there by accident.

## Positioning

A patch bay for OBS: one output can feed many inputs, each input holds one wire, and wires only fit their own type. Outputs can be typed by hand or fed by any app with one HTTP request.

## Operating Context

- Runs on the streamer's own computer, next to OBS, and talks to it through OBS's WebSocket server. That server has to be turned on once in OBS.
- Opened in a browser or as a custom browser dock inside OBS, where it can be very narrow.
- OBS may be closed, restarted or switched to another scene collection while the page is open.

## Capabilities and Constraints

Must not break:

- **Nothing airs by accident.** Typing stays private until Enter or Apply. Wires act at once. Wires only fit their own type.
- **No packages to install.** Plain Node 22 or newer and a single HTML file, with no dependencies and no build step.
- **Works in an OBS dock.** The page stays fully usable at narrow widths.
- **Simple feed for other apps.** One HTTP request creates or updates an output.

How it behaves today:

- Inputs are read from OBS: text, image, media and browser sources. An input that was never wired keeps whatever OBS has.
- Unplugging an input blanks it on stream.
- Anything an app sends to a wired output goes live immediately. An output fed by an app has no edit box.
- A wired output cannot be deleted. Deleting an unwired one cannot be undone, so the page asks for a second press.
- Only this computer can reach it. Requests from other websites are refused.
- Everything a person makes is kept in `~/.local/share/wirelord`, away from the app: outputs, wires and the name of the look in use in `state.json`, and looks in `looks/`. The looks that ship with the app are copied there once, on the first start.
- New users start with the OBS look.
- A look (colors, fonts, text size and spacing) restyles the page, never the stream. Every look, shipped or made by a streamer, is one file in that `looks/` folder, and the page lists only that folder. Hard to read colors get a warning but can be saved.
- App updates must never touch the data folder.

Terms: **output** (something to show), **input** (an OBS source that shows it), **wire** (the link between them), **Apply** (send typed changes), **look** (how the page is styled).

Supported systems: the first public release is for Linux. Windows comes in a later version. macOS is not a target, because the project cannot test on it.

Release: open source under the MIT license, as a zip on GitHub that needs Node 22 or newer.

Known gaps against these goals:

- The OBS port and password are read only from the Linux settings paths (normal and Flatpak), so Windows is not supported yet.
- The Choose… button needs `kdialog` or `zenity`. Without either, the full path has to be pasted.
- The Overlord look names the fonts Chakra Petch and IBM Plex Mono but does not ship them, so a computer without them shows a system font. The other looks use system fonts.
- Listing installed fonts on Windows is written but has not been tested there.

## Brand Commitments

- **The name is Wirelord**, followed by "a patch bay for OBS" wherever a stranger first meets it. "Patch bay" alone describes what it is and is not the name.
- **The look stays customizable** by the streamer. The current look is not a fixed brand.

## Evidence on Hand

- `README.md`: behavior, setup and the HTTP feed.
- `test.mjs`: the rules, checked without OBS.
- `docs/screenshot.png`: the page with invented data.
- `state.json` in the data folder is always someone's personal data. Never ship it or use it as a demo.
- There are no testimonials, user counts or press. Do not invent any.

## Product Principles

1. **On air is sacred.** When speed and safety conflict, make it obvious what goes live and when.
2. **Readable at a glance.** A streamer with split attention can see what feeds what.
3. **Works for a stranger.** No step, path or message assumes a particular person's computer.
4. **Stay small.** Solve it with Node and the browser before reaching for anything else.
5. **Apps and hands are equals.** Whatever the page can set as an output, another app can set too.
