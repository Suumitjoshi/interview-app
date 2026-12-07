/*
 * Azure AI Speech (stub, not implemented). Interface: see recognizer.js.
 *
 * - Server: add GET /api/speech-token that exchanges AZURE_SPEECH_KEY for a 10 minute
 *   token. The key never reaches the browser. Refresh the token every 9 minutes.
 * - Browser: microsoft-cognitiveservices-speech-sdk,
 *   SpeechConfig.fromAuthorizationToken(token, region),
 *   AudioConfig.fromDefaultMicrophoneInput(), SpeechRecognizer.
 * - start()   -> startContinuousRecognitionAsync()
 * - stop()    -> stopContinuousRecognitionAsync()
 * - onPartial -> recognizer.recognizing  (e.result.text)
 * - onFinal   -> recognizer.recognized   (e.result.text)
 * - onState   -> sessionStarted / sessionStopped / canceled
 * - The Content-Security-Policy in server/app.js needs a connect-src entry for the region.
 */
export function createAzureRecognizer() {
  throw new Error('Azure AI Speech is not implemented in this proof of concept');
}
