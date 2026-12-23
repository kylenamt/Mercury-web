# Mercury web demo

Try the [Mercury](https://github.com/kylenamt/AllAmpsOnMePlugin) amp plugin in a browser:
upload a dry guitar recording (DI), morph between four of 760 amp captures while it
plays, and download the result as a WAV.

The plugin's own C++ engine runs in the page as WebAssembly. There is no server side,
and audio never leaves the visitor's computer.

## Run it

Needs Node.js 20 or newer. The compiled engine is included, so there is nothing to install.

```
npm start        # http://localhost:8080
npm test         # engine tests
```

To publish, put the `public/` folder on any static host that uses HTTPS. No special
headers are needed. Turn on gzip or Brotli for `.json`, `.bin` and `.wasm` files.

For GitHub Pages, commit your changes and run `npm run deploy`. It pushes `public/` to
the `gh-pages` branch. Keep `public/.nojekyll`: without it, Pages skips files whose names
start with an underscore.

## How it works

```
app.js (page) --settings--> worker.js (engine, WebAssembly) --audio--> player.js (audio thread)
```

The worker renders about 85 ms ahead of what you hear, so a busy page does not cause
gaps. On a slow device it buffers further ahead, up to about 0.7 s. Downloads are
rendered in a second worker.

Auto level keeps every amp and blend at a similar volume. When a setting changes,
`level-worker.js` renders the loudest second of the clip in the background, measures its
loudness (ITU-R BS.1770) and sends the player one gain towards -18 LUFS. The gain does not
follow the notes, so dynamics are kept. A limiter after it stops peaks above -1 dBFS.

| path | what it is |
|---|---|
| `engine/mercury_web.cpp` | the signal chain: input gain, morph engine, EQ, cab, output gain |
| `engine/vendor/` | DSP copied from the plugin; `SOURCE.json` names the commit. Do not edit here |
| `public/engine.js` | JavaScript wrapper around the WebAssembly engine |
| `public/level.js` | loudness measurement, auto level and the safety limiter |
| `public/models/` | the Delta A2 Tanh 512 v2 model, its core knobs and amp catalogue |
| `public/audio/` | the guitar samples in the menu, from TONE3000, and the default cab IR |
| `public/samples.js` | a fallback speaker and riff, both generated in code |

## Differences from the plugin

- Auto level and the safety limiter exist only here.
- One model, and no profile pasting or `.nam` export.
- Audio always runs at 48 kHz; the browser resamples other files.
- A cab IR (Marshall 1960 4x12, by Airsong) is on by default, because the captures are
  mostly amp only. Load an IR to replace it.

## Rebuild the engine

Needs git and Python 3.

```
npm run setup        # downloads Emscripten and NeuralAmpModelerCore into .deps/ (over 1 GB)
npm run build        # writes public/wasm/
npm run test:native  # also needs g++: compares WebAssembly with a native build
```

To pick up engine or model changes from the plugin, commit them there, then run
`npm run sync -- ../AllAmpsOnMePlugin` and `npm run build`.

## Licence

GPL-3.0, like the plugin. Includes [NeuralAmpModelerCore](https://github.com/sdatkinson/NeuralAmpModelerCore)
(MIT), [Eigen](https://eigen.tuxfamily.org) (MPL-2.0) and [nlohmann/json](https://github.com/nlohmann/json) (MIT).

The guitar samples in `public/audio/` come from [TONE3000's nam-wasm library](https://github.com/tone-3000/nam-wasm/tree/main/library/inputs)
(MIT, see `public/audio/LICENSE.txt`). Groove Thrash is by [pipppriss](https://www.tone3000.com/pipppriss).
