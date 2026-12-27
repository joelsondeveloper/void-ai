/**
 * What the page needs from the browser, and who gives it inside the VOID's apps (docs/parity.md). The web is the
 * reference: an app may add, never lack. tests/parity.test.ts fails when the page starts using something that is not
 * here, or when the proof of a row disappears from the app; web/browser/parity.test.mjs compares the screens.
 */
export type Proof = { file: string; has: string };
export type Need = {
  /** What the person loses without it. */
  gives: string;
  /** "webview": Android's WebView has it. Otherwise, the pieces of the app that give it. */
  android: "webview" | Proof[];
  /** The PC app. Absent: WebView2 has it as Edge does, and desktop-app/parity.mjs compares the two for real. */
  pc?: Proof[];
};

const app = (file: string) => "android-link/android/app/src/main/java/com/voidai/link/" + file;
const shell = "web/app/app-shell.ts";
const pc = (file: string) => "desktop-app/src-tauri/src/" + file;

export const needs: Record<string, Need> = {
  SpeechRecognition: { gives: "falar com o VOID; os estados desligado, dormindo e acordado", android: [
    { file: shell, has: 'define(window, "voidSpeech", AppSpeech)' }, { file: app("PageBridge.kt"), has: '"speech.start" -> start(id)' }], pc: [
    { file: pc("rules.rs"), has: "msSpeechRecognitionServiceUseCetoService" }, { file: pc("rules.rs"), has: "disable-background-timer-throttling" }] },
  speechSynthesis: { gives: "a voz do sistema", android: [
    { file: shell, has: 'define(window, "speechSynthesis", voice)' }, { file: app("PageBridge.kt"), has: '"tts.speak"' }] },
  Audio: { gives: "a voz da nuvem começa sozinha", android: [{ file: app("VoidActivity.kt"), has: "mediaPlaybackRequiresUserGesture = false" }], pc: [{ file: pc("rules.rs"), has: "autoplay-policy=no-user-gesture-required" }] },
  MediaSource: { gives: "a voz começa antes de baixar tudo", android: "webview" },
  AudioContext: { gives: "sons e partículas que seguem a voz", android: "webview" },
  AudioWorklet: { gives: "captura para o VAD (flags de voz)", android: "webview" },
  Worker: { gives: "Smart Turn, voz do dono e componentes gerados", android: "webview" },
  "navigator.mediaDevices": { gives: "o microfone da página (testes e flags de voz)", android: [{ file: app("VoidActivity.kt"), has: "request.grant(sound)" }], pc: [{ file: pc("rules.rs"), has: "PermissionKind::Microphone | PermissionKind::Autoplay => PermissionResponse::Allow" }] },
  "navigator.permissions": { gives: "o estado da permissão do microfone", android: [{ file: shell, has: '"query"' }, { file: app("PageBridge.kt"), has: '"microphone" ->' }] },
  "navigator.clipboard": { gives: "copiar o diagnóstico", android: [{ file: shell, has: '"writeText"' }, { file: app("PageBridge.kt"), has: '"copy" ->' }] },
  "navigator.credentials": { gives: "entrar com a digital ou o Windows Hello", android: [
    // The app does not say "passkeys" yet (docs/research/passkeys.md, Phase 3): there the button does not show and the password works.
    { file: "web/app/passkey.ts", has: "VoidApp\\/\\S+ passkeys" }] },
  Notification: { gives: "o aviso do secretário durante o trabalho, fora da página", android: [
    // Not in the apps yet: the card is on the page, and the system's notification comes with the alarm (secretary, phase 4A).
    { file: "web/app/secretary-panel.tsx", has: "!desktopShell() && !appShell()" }], pc: [{ file: "web/app/secretary-panel.tsx", has: "!desktopShell() && !appShell()" }] },
  "navigator.userActivation": { gives: "saber se já houve um toque", android: "webview" },
  "navigator.userAgent": { gives: "reconhecer o app", android: "webview" },
  requestFullscreen: { gives: "tela cheia", android: [{ file: app("VoidActivity.kt"), has: "override fun onShowCustomView" }, { file: app("VoidActivity.kt"), has: "override fun onHideCustomView" }], pc: [{ file: pc("bridge.js"), has: 'event.key !== "F11"' }] },
  "window.confirm": { gives: "confirmar antes de apagar ou gastar", android: [{ file: app("VoidActivity.kt"), has: "page.webChromeClient = object" }] },
  "window.location": { gives: "conectar o Spotify, no navegador, e voltar", android: [
    { file: app("VoidActivity.kt"), has: "Intent.ACTION_VIEW" }, { file: "web/app/spotify-switch.tsx", has: "if (!appShell() &&" }], pc: [
    { file: pc("rules.rs"), has: "https://accounts.spotify.com/authorize" }, { file: "web/app/spotify-switch.tsx", has: "!desktopShell()) return;" }] },
  _blank: { gives: "abrir as fontes de uma pesquisa", android: [{ file: app("VoidActivity.kt"), has: "Intent.ACTION_VIEW" }], pc: [{ file: pc("main.rs"), has: "on_new_window" }] },
  localStorage: { gives: "as preferências deste aparelho", android: [{ file: app("VoidActivity.kt"), has: "domStorageEnabled = true" }] },
  indexedDB: { gives: "a impressão da voz do dono no aparelho, e a chave dos seus aparelhos se você sincronizar", android: "webview" },
  EventSource: { gives: "a resposta aparecendo aos poucos", android: "webview" },
  matchMedia: { gives: "toque, menos movimento e telas pequenas", android: "webview" },
  "?debug=voz": { gives: "o diagnóstico da voz (um app não tem barra de endereço)", android: [
    { file: app("VoidActivity.kt"), has: "/?debug=voz" }, { file: "android-link/src/main.ts", has: "voiceDiagnosis: true" }], pc: [{ file: pc("main.rs"), has: '"voice-debug" => diagnose(app)' }] },
};

/** Browser features a page may use. What a WebView can lack is here even while the page does not use it. */
const known = new RegExp([
  "navigator\\.\\w+", "window\\.(?:confirm|prompt|alert|open|print|location)", "_blank", "\\?debug=voz",
  "\\b(?:SpeechRecognition|speechSynthesis|MediaSource|AudioContext|AudioWorklet|MediaRecorder|requestFullscreen|requestPictureInPicture|localStorage|sessionStorage|indexedDB|EventSource|WebSocket|BroadcastChannel|Notification|PushManager|SharedWorker|PaymentRequest|matchMedia|showOpenFilePicker|showSaveFilePicker|geolocation)\\b",
  "new (?:Worker|Audio)\\(", "type=\"file\"", "\\sdownload=",
].join("|"), "g");

/** The features used by a source file, by the names of `needs`. Comments do not count. */
export function featuresOf(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  return [...new Set([...code.matchAll(known)].map(([found]) => found.replace(/^new (\w+)\($/, "$1").trim()))];
}
