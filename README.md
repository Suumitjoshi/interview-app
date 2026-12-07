# Meeting Reference Panel (proof of concept)

A private side panel for a live meeting. It listens through the microphone, shows what was said, and when a question is asked it shows a short pointer-style answer.

## Run

**The browser version below is visible to others when you share your screen.** For a panel they can not see, use the [desktop app](#desktop-app-windows).

Needs Node.js 20.12 or later, and Chrome or Edge.

```
npm install
copy .env.example .env      (macOS/Linux: cp .env.example .env)
```

Put `GOOGLE_API_KEY` and `ANTHROPIC_API_KEY` in `.env`, then:

```
npm start
```

Open http://localhost:3000, press **Start meeting** and allow the microphone.

If the fallback has no key, the app waits up to 10 seconds for the first choice instead of giving up at the fallback timeout.

Answers are pointers only, plus a flow or sequence diagram when the client asks for one. To make them quick, a heard question is sent to the model before you press **Get answer** (switch off under **Settings**), and if Google's first model has sent nothing after 1.5 seconds a second one is asked as well. Both use extra API credit.

Model IDs are set in `.env` (`GOOGLE_MODEL`, `ANTHROPIC_MODEL`). Check the providers' current model names before use.

## Desktop app (Windows)

```
npm install
npm run get-model        (once: downloads the 57 MB speech model into models/)
npm run desktop
```

It uses the same `.env`. The panel is a small window that stays on top of other applications and is left out of screen sharing, screenshots and recordings (Windows 10 version 2004 or later; on anything else it refuses to start). It has no taskbar button.

| Key, from any application | Does |
|---|---|
| `Ctrl+Alt+A` | Get answer |
| `Ctrl+Alt+H` | Hide or show |
| `Ctrl+Alt+0` / `1` / `2` | Me / Client / Team member |
| `Ctrl+Alt+M` | Let mouse clicks pass through the panel, and back |
| `Ctrl+Alt+PageUp` / `PageDown` | More or less solid |
| `Ctrl+Alt+Q` | Quit |

Differences from the browser version:

- **Speech is written down on this computer** with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and the Kroko English streaming model, because the browser's speech recognition does not work inside a desktop shell. No audio leaves the computer, no key or internet is needed for it, and words appear while the client is still talking. It is English only and has no question marks. Check the [model's licence](https://huggingface.co/Banafo/Kroko-ASR) before commercial use. `SPEECH_MODEL_DIR` points to another model with the same files.
- **Choosing Me or Team member** discards the audio at once but leaves the microphone open (Windows keeps showing it as in use), so switching back to Client loses no words. **End meeting** closes it.
- **It uses the microphone only.** With headphones on, the client is not picked up.
- Drop-down lists are shown open in place, and **Download** saves straight to the Downloads folder, because pop-up lists and save dialogs would be visible to others.

Before relying on it, share your screen in each meeting app you use and check from a second device that the panel is not there. A camera pointed at your screen, or someone looking over your shoulder, can still see it.

## Other commands

| Command | What it does |
|---|---|
| `npm test` | Rule and server tests against local stand-in models. No keys or internet needed. |
| `npm run fake` | Runs the panel with stand-in models, to try the screen without keys. Answers are sample text. |
| `npm run measure` | With `npm start` running in another window, times ten sample questions. Uses API credit. |

## Keys

| Key | Does |
|---|---|
| `Enter` or `Alt+A` | Get answer |
| `Alt+H` | Hide or show |
| `Esc` | Hide at once |
| `0` | I am speaking (not recorded) |
| `1` | The client is speaking (recorded) |
| `2` | A team member is speaking (not recorded) |

The keys work only while the panel's browser window has focus.

## Who is speaking

The browser cannot tell voices apart, so you choose who is talking: `0` Me, `1` Client, `2` Team member (or click the buttons above the transcript). **Only the client is recorded.** Choosing Me or Team member closes the microphone: nothing is shown, kept or sent. Press `1` as soon as the client starts, because words spoken before that are not captured. **Start meeting** begins with Client selected.

## Pauses

If the client carries on within 6 seconds (change it under **Settings**), the words join their last line and the line keeps a single answer. In automatic mode the answer starts after 2.5 seconds of quiet, and is replaced if they go on to say much more. In manual mode, press **Get answer** again to include what was added.

## Privacy

Meeting audio is sensitive.

- **Transcript text** (the question and up to three earlier lines, plus the optional usual focus) is sent to the model providers. This app does not send them audio.
- **Desktop app:** audio is turned into text on this computer and is neither sent anywhere nor stored. Only transcript text goes to the model providers.
- **In the browser version, speech recognition is done by the browser.** Chrome and Edge's Web Speech API sends **microphone audio** to the browser vendor's speech service. If that is not acceptable, replace the recognizer (see `public/speech/`) before using this with a client.
- Nothing is stored on the server. The transcript and answers live in the browser tab and are gone when it closes. Settings and the meeting name are kept in the browser's local storage.
- Server logs contain model names, timings and error codes only, never transcript text.
- Check each provider's data retention and training terms for your key, especially on free tiers.
- **Get consent from all participants before using this in a client meeting.**

## Limits to know before a real meeting

- The microphone hears only what reaches it. With headphones on, the other participants are not picked up.
- A browser page cannot tell whether you are sharing your screen. The "Prototype controls" strip only simulates it. Do not share the screen or window that shows the panel. See `docs/desktop-notes.md`.
- A second device is the safest setup, but browsers allow the microphone only on `localhost` or HTTPS. Opening `http://<your-computer-ip>:3000` on a phone will show the page without a working microphone. It needs HTTPS in front of the server, with access control, because anyone who can reach the server can spend your API credit. By default the server accepts connections from this computer only.

## Layout

```
desktop/           Desktop shell (Electron): overlay window and shortcuts
server/            Express app, model chain (chain.js), prompt, providers
public/            Static page: app.js (screen), logic.js (rules), speech/ (recognizer and stubs)
test/              Tests and stand-in model server
scripts/           Timing script
docs/              Desktop wrapper notes
meeting-panel-build-prompt.md   The plan
meeting-reference-panel.html    Original prototype, kept for reference
```

## Building the Windows executable

```
npm run build
```

This writes a portable folder, `release\Meeting Panel-win32-x64\`. Run `Meeting Panel.exe` from it. The build carries the speech model and needs no install. Keys are read from a `.env` file **next to the exe** (copy yours there, or enter them in Settings → Model providers). The build never includes your `.env`. Remove that file before you share the folder with anyone.
