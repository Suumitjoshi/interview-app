# Meeting Reference Panel (POC)

Standalone project. The AiAudit notes in the parent `CLAUDE.md` do not apply here.

- Plan and requirements: `meeting-panel-build-prompt.md` (v2, rewritten after studying ParakeetAI). Read it before changing behaviour.
- Original prototype (reference only, not served): `meeting-reference-panel.html`.
- Run steps and layout: `README.md`.

## Rules (always apply)

- Node 20+ and Express. No database. Plain HTML, CSS and JavaScript in `public/`, no framework or build step.
- API keys stay in `.env` on the server. They can also be entered in Settings → Model providers (`public/keys.js`, `server/settings.js`): the page posts a key once to `/api/config` (local requests only), the server writes it to `.env` and uses it at once, and the page is only ever told whether a key is set and its last four characters. Keys never go in localStorage, request bodies for answers, or logs. Models, backup models, thinking level and Fast mode are editable there too; the defaults are `gemini-3.5-flash`, `gemini-3.6-flash,gemini-3.5-flash-lite`, `minimal`, `claude-haiku-5-5` and fast mode on (`DEFAULTS` in `server/settings.js`, and **Reset models to defaults**).
- Logs must never contain transcript text. The Instructions/Context box is sent with each request, so it must never be logged either.
- No "AI" wording, emoji or robot icons on screen. (The original "no gradients, must not look like an AI product" rule was dropped at the user's request: the UI now has a branded, polished look like ParakeetAI — a brand mark, indigo accent, cards and shadows. See the UI section below.)
- The panel must never show in a shared screen; when unsure, hide.
- Out of scope: meeting bots, automatic speaker identification, accounts, database, document upload.

## Design decisions (how we built it, and why we differ from the prototype)

- Answers come from model knowledge only — no Documents tab, local matching or "Quick match".
- Speaker is chosen by hand: Me, Client, Team member. Only the client is recorded; input for the other two is kept running but discarded so the stream never reopens. Automatic speaker identification stays out of scope.
- Pauses: one speaker's phrases join into one line with one answer. Answering is **automatic by default** (`trigger: 'auto'`): it fires after 2.5 s of quiet (`AUTO_QUIET_MS`), re-waiting while `recognizer.busy()`, so it never answers mid-sentence; with `prepare: true` the answer is pre-fetched when the question is first heard. A one-time migration (`mrp.autoTrigger`) moves anyone saved on `manual` to `auto`. Manual mode (press Enter / Get answer) stays available in Settings.
- Answers are pointers only plus the `CHECK` flag — no direct line, source, confidence, topic or detail. Headings are `# ` lines; component questions get names only; no "we" for general knowledge. Answers cover only what was asked.
- Diagrams, when asked for, come as a mermaid block drawn on screen (library served locally; CSP allows inline styles for it); "Copy diagram text" gives the code.
- First Google model is `gemini-3.5-flash` for accuracy, with backups asked in parallel (hedged) when the first is slow; Anthropic Claude Haiku is the fallback. The hedge (`hedged` in `providers/google.js`) also covers a **mid-stream break**: the winning model's output is buffered until it is a usable answer before anything is sent, so if it 503s early another still-running model is picked up with no half answer shown; once usable, the losers are aborted and the rest streams. The chain (`chain.js`) additionally keeps a usable partial on a late break when no ready fallback remains. This fixed intermittent blank answers when Google 503s mid-stream and no `GOOGLE_BACKUP_MODEL`/Anthropic key covers it (the user has no backup model set). Typing effect is off by default. The answer is prepared when a question is first heard (setting).
- Question detection ignores leading fillers ("and", "so", "okay"), since speech text often has no question mark.
- Desktop window is 75% wide and 85% tall (raised from 50% to cut scrolling); on it the answer is the wide left column and the transcript/history the narrow right column.

## v2 direction (from studying ParakeetAI — build in parts, see plan section 15)

The build prompt is now v2. These are the agreed changes we build toward, on the current codebase, in order:

1. **Capture source (done):** the user picks per meeting — **Microphone** (default, reliable) or **System audio** (loopback, so the client is heard with headphones on). System audio was briefly the default but could hang on "Starting" when the loopback grant could not be made, so: the default is now `mic`; `getDisplayMedia` has an 8 s timeout in `openStream`; the Electron `setDisplayMediaRequestHandler` always calls `done()` (2 s guard, denies cleanly) instead of leaving the request open; and if system audio still fails the recognizer **falls back to the microphone for the session** (`onFallback`) rather than leaving the panel stuck, updating the setting, chip and a banner. The fallback fires on two conditions: the stream fails to open, **or** a system stream opens but carries only silence for 2.5 s (loopback often "succeeds" yet is silent on machines where it is unsupported — detected by checking sample amplitude). A one-time localStorage migration (`mrp.sourceReset`) moves anyone whose saved `source` was `system` onto `mic`, since the old default trapped them on a silent source. Browser is mic-only. System audio is now opt-in and unconfirmed on the user's machine; the mic path works. The desktop shell grants loopback via `setDisplayMediaRequestHandler` returning `audio: 'loopback'` with `useSystemPicker: false` (no picker window to show on a share). `createLocalRecognizer({ source })` opens either stream; `setSource()` switches live. Transcription stays local (sherpa-onnx). Setting key: `source`; top-bar chip `#sourceChip`; desktop-only setting `#sourceField`.
2. **Live answer controls (done):** an **"About you"** Settings group plus answer-style controls, all persisted and sent with every `/api/answer`, validated in `readRequest`, threaded into `buildPrompt`:
   - **Role** (`role`, default `technical-architect`; custom via "Something else…" + `roleCustom`) — primary framing; changes depth/angle (CTO=strategy, architect=patterns, developer=implementation). `ROLE` map + `roleFraming` in `prompt.js`; unlisted role used verbatim.
   - **Cloud and tech stack** (`stack`, ≤200) — answers use these instead of defaulting to AWS ("The user's cloud and tech stack: …"). Verified: with `stack: GCP` answers use Google Secret Manager/GKE, not AWS.
   - **Experience and skills** (`background`, ≤1500) — gist of the user's CV; answers draw on it without claiming more.
   - **Format** (`pointers` / `script-pointers` / `script`, default `script`), **Tone** (`architect` / `plain` / `consultative`), and **Extra instructions for this meeting** (`instructions`, ≤2000, overrides style, never logged). Role is the primary framing — like ParakeetAI asking the job position up front — and visibly changes depth and angle (CTO = strategy/risk/cost; architect = patterns/components; developer = implementation). `ROLE` map in `prompt.js`; an unlisted role is used verbatim as "a &lt;role&gt;"; default `technical-architect`; the client sends `roleCustom` when role is `custom`; the server passes `role` straight through (`clean`, 60 chars) and the prompt frames it with `roleFraming`. Sent in the `/api/answer` settings; validated in `readRequest`; threaded into `buildPrompt`. The Instructions block is appended last and told it wins on conflicts with Format/Tone but never over the Accuracy rules. `script` format emits one `- ` sentence per line (keeps the parser and the chain's usable-answer check working) and scales its sentence count with the length setting (`SENTENCES` in `prompt.js`). Instructions must never be logged, same as transcript text. **`script` is the default** (the user found short-note pointers unhelpful); a one-time migration (`mrp.scriptFormat`) moves anyone saved on `pointers` to `script`. The client default is `script`; the server's own fallback for an invalid format stays `pointers`. The "Answer length" labels were reworded format-neutral (they said "pointers a section").
3. **Answer quality pass (done):** evaluated the live model across every question type. The prompt was already accurate and fast (~1-2.5 s); the targeted fixes were: comparisons are tables (see Answer layout); opinions lead with a plain recommendation, no "Direct recommendation:" label; no pointer may start with a label; tone now applies to every pointer, heading and example, not just the lead line; the `plain` tone spells out or skips jargon; a `CHECK:` line is always required. Earlier empty "No model answered" results were transient hedge/rate-limit races, not a prompt fault. Also fixed `scripts/measure.js` (it looked for the long-removed `DIRECT:` line to time first words; now uses the first chunk).
4. **Polish (done):**
   - **Auto-detect a call starting: deliberately not built.** ParakeetAI prompts to "join" a detected Meet/Teams call; our panel never joins a call and is already always excluded from capture, so there is nothing to prompt. Reliably detecting a call from a sandboxed Electron renderer needs native window-title inspection (fragile, OS-specific, low payoff). Skipped rather than add brittle code.
   - **Notes tidied:** in the Q&A list the diagram block is now indented under its question (every fence and body line gets the 3-space indent), and the "Check before quoting." note comes before the diagram, not after. `notesText` in `public/logic.js`.
   - **Invisibility re-verified (by review):** Part 1 added audio capture and the `display-capture` permission but did not touch any invisibility guard — `setContentProtection(true)` (set before first show and on every show), the hard throw if it is not honoured, `skipTaskbar`, `screen-saver` always-on-top, and the Windows-build gate are all intact. The loopback `getDisplayMedia` stream is consumed only inside our renderer (video track stopped at once) and does not affect what other apps capture. A live second-device check in a real meeting is still the user's to do.

Context about the user and meeting comes from the Instructions/Context box, not document upload (upload stays out of scope). We keep explicit speaker selection rather than ParakeetAI's guess-and-sometimes-answer-yourself approach, and local transcription rather than their cloud (Speechmatics).

## UI (overhauled toward ParakeetAI's look and flow)

Could not watch ParakeetAI's YouTube videos (no video/audio capability; YouTube pages return an empty shell). Reverse-engineered the flow from the site/FAQ and video titles. The user chose a branded look over the old "plain, must not look like an AI product" rule. Built as a trio:

- **Session-setup screen (`#setup`)** — a first screen shown before a meeting, like ParakeetAI's "start a session". Fields: Meeting name (`title`), Role (+ custom), Cloud/stack. **Start session** → `openPanel()` + `startMeeting()`. **Edit session** button in the bar → `openSetup()` (ends the meeting, returns to setup). Role/stack/title were moved out of the Settings tab to here; `background`, answer-style and the rest stay in Settings. In desktop mode `#setup select` is also rendered in-place (no native popups).
- **Branded restyle (`styles.css`)** — new palette (indigo `--accent`, soft surfaces, `--radius`/`--shadow`), a gradient brand mark (`.brand-mark`), pill chips and tabs, card shadows. `start`/`end`/`openPanel`/`openSetup` refactored out of the old `micBtn` toggle in `app.js`.
- **Cleaner live panel** — bigger answer type (17px), accent list markers, a pulsing green "Listening" chip (`.chip.live::before`).

The bar shows the meeting name read-only (`#barTitle`, `showBarTitle()`), since the name is edited on the setup screen. All `data-setting` wiring is unchanged and keys are unique (no double-binding).

- **Start-up:** the speech model loads at app launch (about 4-5 s). Start is not gated on it: audio is queued in the page until the engine is ready. Memory is a user priority: hardware acceleration and spellcheck are off, the Anthropic SDK loads only when a key is set and needed, speech uses at most 2 threads. The desktop app also opens the microphone at load and on return to setup (`recognizer.prepare()`), discarding audio until the meeting starts, so the first Start has no capture boot step. Mic only, not system audio.

## Misheard technical terms

- The local speech model writes some technical names as sound-alike words (".NET Core" came out as ".NET code"). The prompt tells the model to answer about the intended term; and `fixTerms` in `public/logic.js` rewrites ".net code" to ".NET Core" only in definition or .NET comparison phrasing, since ".NET code" is also a real phrase.

- Every answer starts with an `ASKED:` line: the model's corrected reading of the question (user wants misheard words fixed smartly). The screen, history, copy and notes show it (`questionOf`); the transcript keeps what was heard.
- The transcript keeps only two messages, the current one and the one before (`KEPT_LINES`, user request); the questions list is kept in full. So `EARLIER` carries at most one or two lines.
- A **Clear** button by "Questions so far" empties transcript, questions, answer (and so notes); two clicks, no dialog.

## Context between questions

- The prompt answers only QUESTION and uses EARLIER (last 3 lines) just for back-references. Checked live: an unrelated new question no longer picks up the old topic; "explain the second one" still uses it.
- Open: a new unrelated question spoken within the pause window (`pause`, default 6 s) joins the previous line, and the answer mixes both. Prompt rules alone did not fix this in live tests.

## Answer layout

- Top of every answer: a "Points:" line listing the main points (user request). It is built on screen from the pointer leads and table row names (`mainPoints` in `public/logic.js`), not asked of the model; explanations follow below.
- Differences and comparisons come as a markdown pipe table in every format: first column the basis, then one column per thing compared, with a 1-2 line explanation below the table (user request). `parseAnswer` fills `answer.table`; `server/usable.js` counts a table with one full row as a usable answer.

## Answer length and loading

- User wants real length differences: `LENGTH` in `server/prompt.js` sets sentences, pointers, table rows, scope and `maxTokens` per setting (short 2-3 sentences; standard elaborated, 7-10; long 8-12 main points, then depth per point). Only Short keeps the "answer only what was asked, names only" rules.
- Answers load progressively: text appears as it streams, with shimmer placeholder bars (`loading()` in `public/app.js`) until done.

## Long answers are explained on scroll

- Long (`detailed`) first gives the main points; each pointer (or each table row for a comparison) is then explained in depth by its own `/api/answer` request with `detail` set, when scrolled into view or within 1.5 screens below it (prefetch, so there is no wait on arrival; visible first, up to 4 in flight, 3 for prefetch) (`loadVisible` in `public/app.js`, `detailPrompt` in `server/prompt.js`). Key terms come as `**...**` and are highlighted. Copy and notes include only explanations already loaded. This is what the user means by lazy loading.

## Pointer leads

- Every pointer starts with a 2 to 4 word lead and a colon (user request); the screen shows it in bold (`splitLead` / `boldPart` in `public/logic.js`; a bare component name is bold in full). Asterisks from the model are stripped.

## Desktop app

- Added at the user's request (`desktop/`, `npm run desktop`), replacing the plan's "out of scope" for a desktop wrapper. Windows only.
- Executable: `npm run build` (`@electron/packager`, `--no-asar` because sherpa-onnx and the model files can't load from an asar) → `release\Meeting Panel-win32-x64\Meeting Panel.exe`. When packaged, `.env` is read from and written beside the exe (`envFile` in `desktop/main.js`), never bundled.
- Anything that opens a separate native window (drop-down popups, dialogs) would be visible in a shared screen: avoid it.
- Speech to text in the desktop app runs locally (sherpa-onnx, model in `models/`, fetched by `npm run get-model`); the user wants no cloud transcription. The browser version is unchanged.

## Checks

`npm test` after any change to `server/` or `public/logic.js`.

## Mock interview

- A second mode beside the live meeting, switched by the **Live meeting / Mock interview** pills at the top of the setup card (`#mock` screen, `public/mock.js`). Screens are tracked by `screen` in `app.js` (`setup`, `panel`, `mock`); `applyVisibility` blanks all three when hidden, so sharing rules cover it.
- The user pastes the **job description** and **CV** (the CV is prefilled from the Settings "experience" box). `POST /api/interview` (`server/interview.js`) streams through the same chain as answers, in three steps: `question` (one question from the JD and CV, no repeats), `feedback` (SCORE plus Strength / Improve / Missing / Stronger answer), `summary` (overall score, verdict, strengths, gaps, what to practise). Replies use `- ` lines so `isUsable` works; `public/interview-logic.js` parses them.
- **Speak and listen:** questions can be read aloud (browser `speechSynthesis`); answers can be spoken (the existing recognizer, handlers swapped for the mock and restored on leaving) or typed. Spoken words land in an editable box and are sent on Submit. The microphone is not opened while a question is being read, and system audio is switched to the microphone in the mock so the interviewer's voice is not heard as the answer.
- JD, CV, questions and answers are never logged (tested). They are saved in localStorage (`mrp.mock.v1`) on this computer. The screen says "Interviewer", never "AI".
- Not browser-tested end to end yet: the server and parsing are covered by `npm test`; the screen itself needs a manual run (`npm run desktop`).
- **Mock extras:** *Gap report* (`mode: gaps`, button on the mock setup screen; its Missing/Thin areas are sent as `gaps` and steer about one question in three). *Follow-ups*: the marking reply carries a `Follow-up:` line (not for a follow-up itself); follow-ups are not counted in the question total. *STAR check*: the marking reply carries `STAR: S= T= A= R=` (or `n/a`) and a `STAR tip:`. *Spoken coaching* (`coachStats` in `public/interview-logic.js`) is worked out on this computer, no model call: pace from the engine's phrase timings, length, filler words; shown only when some of the answer was spoken.
- **Styles and history:** *Interview style* (`style`: manager, phone, panel, deep; `STYLE` in `server/interview.js`) shapes the questions, marking and debrief. *Practice history* is kept in localStorage (`mrp.mock.history.v1`, newest last, at most 30): date, style, role, overall score, the debrief lines and each question's score, never the answers. It shows as a bar trend and expandable sessions on the mock setup screen, a "vs last session" line on the result, and a two-click Clear. Helpers: `addSession`, `trend`, `compareText`.
- **Preparation lists:** two more modes on `/api/interview`: `bank` (likely questions, why asked, and a suggested answer in the user's voice from the CV, with `[placeholders]` where the CV gives no detail; never invented incidents) and `ask` (six questions for the candidate to ask the interviewer, from the JD only). Buttons on the mock setup screen open a `prep` view; results stream in and are cached in memory per input set. Parsed by `parseGroups`; the bank also uses the gap report's missing areas when it has been run.

## Post-meeting summary

- Notes tab → **After the meeting** (`public/summary.js`, `public/summary-logic.js`, `server/summary.js`, `POST /api/summary`). Sends the questions the client raised (oldest first, each with its first three prepared points) and gets back summary lines, decisions, action items (what | who | when), follow-ups and a draft email (`Subject:` then body, signed `[Your name]`). The email tone is Warm, Formal or Brief, and "Email to" names the recipient.
- Only the client's side is recorded, so the prompt forbids claiming what the user said, promised or agreed; anything unconfirmed goes in `[square brackets]`. Meeting text is never logged (tested). Clear on the Live tab also clears the summary.

## Settings screen

- Settings is a screen of its own (`#settings`, `screen === 'settings'` in `app.js`), not a tab inside the live panel, because it applies to the live meeting and the mock interview alike. It opens from a **Settings** button on the start screen and the mock screen, and from the panel's Settings tab; **Back** returns to wherever it was opened from. The meeting or mock interview keeps running underneath. `applyVisibility` blanks it with every other screen when sharing forces a hide, and the meeting shortcuts (Enter, 0/1/2, Alt+A) only work on the live panel.
