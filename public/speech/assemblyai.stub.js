/*
 * AssemblyAI streaming transcription (stub, not implemented). Interface: see recognizer.js.
 *
 * - Server: add GET /api/speech-token that creates a temporary streaming token from
 *   ASSEMBLYAI_API_KEY.
 * - Browser: getUserMedia -> AudioWorklet producing 16 kHz 16-bit PCM -> WebSocket to the
 *   streaming endpoint with the temporary token.
 * - start()   -> open microphone and socket
 * - stop()    -> send the terminate message, stop the tracks
 * - onPartial -> turn messages that are not yet ended
 * - onFinal   -> turn messages marked end of turn
 * - onState   -> socket open / close; reconnect after 150 ms
 * - Check the provider's current documentation for endpoint and message names.
 */
export function createAssemblyAiRecognizer() {
  throw new Error('AssemblyAI is not implemented in this proof of concept');
}
