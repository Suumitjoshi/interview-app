/*
 * Deepgram live transcription (stub, not implemented). Interface: see recognizer.js.
 *
 * - Server: either mint a short-lived token from DEEPGRAM_API_KEY, or proxy the
 *   WebSocket so the key stays on the server.
 * - Browser: getUserMedia -> MediaRecorder (or AudioWorklet for raw PCM) -> WebSocket
 *   to wss://api.deepgram.com/v1/listen?interim_results=true&punctuate=true
 * - start()   -> open microphone and socket
 * - stop()    -> send {"type":"CloseStream"}, stop the tracks
 * - onPartial -> messages with is_final false
 * - onFinal   -> messages with is_final true (channel.alternatives[0].transcript)
 * - onState   -> socket open / close; reconnect after 150 ms
 * - Check the provider's current documentation before building.
 */
export function createDeepgramRecognizer() {
  throw new Error('Deepgram is not implemented in this proof of concept');
}
