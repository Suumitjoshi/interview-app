# Desktop app notes

Built in `desktop/` with Electron. See the README for use.

## What is done

- The main process starts the Express server on `127.0.0.1` (port 3939, or a free one) and opens an always-on-top window on it.
- `setContentProtection(true)` is set before the window is shown and again on every show. On Windows this reads back as display affinity `0x11` (excluded from capture).
- Global shortcuts for answer, hide, speaker, click-through, opacity and quit.
- Speech to text on this computer: `public/speech/local.js` streams the microphone to `server/speech/` (sherpa-onnx in a worker thread). Cloud transcription through Gemini was tried first and dropped: 1 to 12 seconds per phrase.
- Models compared on an i5-11320H: Kroko streaming Zipformer needed 3.2 s of work for 15 s of audio; Nemotron 0.6B needed 13.6 s.

## Not done

- **Detecting screen sharing.** Nothing tells the app that another program is sharing. It relies on the window being excluded from capture.
- **macOS and Linux.** Newer macOS capture methods can ignore content protection, so the app only starts on Windows.
- **Capturing the computer's own sound**, which would pick up the client when you wear headphones.
- **Installer.** The app runs from this folder with `npm run desktop`.
- **Other languages.** The bundled speech model is English only.
