/**
 * Void Link for Android, stage 3 (the app): what the app reads from the QR of the Painel de controle, and the name it
 * sends. The QR must lead to the hosted VOID only, so a QR from elsewhere can never send the device token away. The
 * native part (Kotlin) has its own tests (android-link/android/app/src/test); nothing here touches a phone.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { ago, deviceName, parsePairingLink } from "../android-link/src/link.js";
import { pairingLink } from "../src/desktop/pairingQr.js";
import { detectBrowser, embeddedAdvice } from "../src/web/voice-diagnostics.js";

const code = "a".repeat(10) + "B_c-" + "9".repeat(18);

test("the app reads exactly the link the server puts in the QR", () => {
  assert.deepEqual(parsePairingLink(pairingLink("https://void-ai-roan.vercel.app", code)), { server: "https://void-ai-roan.vercel.app", code });
});

test("anything else is refused before any request: another scheme, a short code, a server that is not plain https", () => {
  const refused = [
    "https://void.example/pair?code=" + code,
    "voidlink://other?server=https%3A%2F%2Fvoid.example&code=" + code,
    "voidlink://pair?server=https%3A%2F%2Fvoid.example&code=curto",
    "voidlink://pair?server=http%3A%2F%2Fvoid.example&code=" + code,
    "voidlink://pair?server=http%3A%2F%2F127.0.0.1%3A3030&code=" + code,
    "voidlink://pair?server=https%3A%2F%2Fuser%3Apw%40void.example&code=" + code,
    "voidlink://pair?server=https%3A%2F%2Fvoid.example%2Foutro&code=" + code,
    "voidlink://pair?server=https%3A%2F%2Flocalhost&code=" + code,
    "voidlink://pair?code=" + code,
    "texto qualquer",
  ];
  for (const text of refused) assert.ok("error" in parsePairingLink(text), text);
});

test("the phone's name fits what the server accepts", () => {
  assert.equal(deviceName("Pixel 9 Pro"), "Pixel 9 Pro");
  assert.equal(deviceName("SM-S921B/DS (Galaxy)"), "SM-S921B DS Galaxy");
  assert.equal(deviceName("   "), "Celular");
  assert.match(deviceName("x".repeat(90)), /^x{60}$/);
  assert.match(deviceName("Moto g٧ 5G"), /^[\p{L}\p{N} ._-]{1,60}$/u);
});

test("history times in words", () => {
  const now = 1_800_000_000_000;
  assert.equal(ago(now - 20_000, now), "agora");
  assert.equal(ago(now - 5 * 60_000, now), "há 5 min");
  assert.equal(ago(now - 2 * 3_600_000, now), "há 2 h");
  assert.equal(ago(now - 26 * 3_600_000, now), "há 1 dia");
});

test("the VOID's screen in the app: not reachable by other apps, no native bridge, no files, the microphone only for itself", () => {
  const root = "android-link/android/app/src/main/";
  const manifest = readFileSync(root + "AndroidManifest.xml", "utf8");
  const declared = /<activity\s[^>]*android:name="\.VoidActivity"[^>]*>/s.exec(manifest)?.[0] ?? "";
  assert.match(declared, /android:exported="false"/);
  const screen = readFileSync(root + "java/com/voidai/link/VoidActivity.kt", "utf8");
  assert.doesNotMatch(screen, /addJavascriptInterface|BridgeActivity|setWebContentsDebuggingEnabled\(true\)/);
  for (const rule of ["allowFileAccess = false", "allowContentAccess = false", "MIXED_CONTENT_NEVER_ALLOW", "request.deny()", "RESOURCE_AUDIO_CAPTURE", "VoidPage.inside(url, origin)", "VoidPage.inside(request.origin.toString()",
    'addWebMessageListener(page, "voidNative", setOf(origin))', "takeIf { mainFrame }"]) {
    assert.ok(screen.includes(rule), rule);
  }
  // The icon's shortcut goes through the one exported screen.
  assert.match(readFileSync(root + "res/xml/shortcuts.xml", "utf8"), /targetClass="com\.voidai\.link\.MainActivity"/);
});

test("inside the VOID app the page is not taken for another app's browser", () => {
  const app = detectBrowser("Mozilla/5.0 (Linux; Android 17; SM-S911B Build/BP2A; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 VoidApp/0.4.24");
  assert.deepEqual(app, { name: "app do VOID", platform: "Android", embedded: "" });
  assert.equal(embeddedAdvice(app), "");
  assert.equal(detectBrowser("Mozilla/5.0 (Linux; Android 17; wv) Chrome/140.0 Mobile").embedded, "navegador embutido de outro app");
});

test("every WebView of the app answers when the page's process dies: one that does not takes the whole app down", () => {
  const root = "android-link/android/app/src/main/java/com/voidai/link/";
  const local = readFileSync(root + "MainActivity.java", "utf8");
  assert.match(local, /addWebViewListener\([\s\S]*onRenderProcessGone[\s\S]*return true;[\s\S]*super\.onCreate/, "registered before the bridge exists");
  const screen = readFileSync(root + "VoidActivity.kt", "utf8");
  assert.match(screen, /onRenderProcessGone[\s\S]*?flush\(\)[\s\S]*?VoidPage\.reopens[\s\S]*?return true/);
  assert.match(screen, /VoidPage\.session\(url, origin\)\) CookieManager\.getInstance\(\)\.flush\(\)/);
});

test("talking to the VOID: recognition only on the phone, the microphone only behind a screen or the listening's own switch", () => {
  const root = "android-link/android/app/src/main/";
  const code = readdirSync(root + "java/com/voidai/link").map((name) => readFileSync(root + "java/com/voidai/link/" + name, "utf8"));
  const all = code.join("\n");
  assert.match(all, /createOnDeviceSpeechRecognizer\(/);
  assert.doesNotMatch(all, /[^e]createSpeechRecognizer\(|MediaRecorder\(/, "the common recognizer may use the cloud");
  assert.doesNotMatch(all, /force-stop|forceStopPackage/);
  const panel = readFileSync(root + "java/com/voidai/link/ListenActivity.kt", "utf8");
  assert.match(panel, /override fun onStop\(\)[\s\S]*?speech\.cancel\(\)/);
  assert.doesNotMatch(readFileSync(root + "java/com/voidai/link/BubbleService.kt", "utf8"), /DeviceSpeech|SpeechRecognizer/);
  const manifest = readFileSync(root + "AndroidManifest.xml", "utf8");
  // One service holds the microphone, closed to other apps, and only its own switch turns it on.
  assert.deepEqual([...manifest.matchAll(/<service\s+android:name="([^"]+)"[^>]*foregroundServiceType="microphone"/g)].map(([, name]) => name), [".ListenService"]);
  assert.match(manifest, /name="\.ListenService"\s+android:exported="false"/);
  assert.match(manifest, /name="\.BubbleService"\s+android:exported="false"\s+android:foregroundServiceType="specialUse"/);
});

test("the continuous listening is off by default, records only to the memory of the phone, and never confirms by itself", async () => {
  const kotlin = (name: string) => readFileSync("android-link/android/app/src/main/java/com/voidai/link/" + name, "utf8");
  assert.match(kotlin("LinkState.kt"), /getBoolean\("listen", false\)/);
  // "Mostrar bolinha flutuante": on until the user turns it off, and then off for good.
  assert.match(kotlin("LinkState.kt"), /getBoolean\("bubble", true\)/);
  assert.match(readFileSync("android-link/src/main.ts", "utf8"), /toggle\("Mostrar bolinha flutuante"/);
  const names = readdirSync("android-link/android/app/src/main/java/com/voidai/link");
  assert.deepEqual(names.filter((name) => /AudioRecord\.Builder\(|AudioRecord\(/.test(kotlin(name))), ["Ears.kt"]);
  const ears = kotlin("Ears.kt");
  assert.doesNotMatch(ears, /FileOutputStream|VoidApi|HttpURL|Log\./, "the sound goes nowhere but to the recognizer of the phone");
  const service = kotlin("ListenService.kt");
  assert.doesNotMatch(service, /Log\./);
  assert.match(service, /dialogue\.ask\(command, true\)/, "what it hears goes marked as heard without a touch");
  assert.match(kotlin("VoidApi.kt"), /if \(!handsFree\) \{ text\(path, body\); return \}\s+body\.put\("handsFree", true\)/);
  assert.match(service, /isKeyguardLocked\) \{\s+UnlockActivity\.after/);
  // On an older server the app keeps back every word that confirms.
  const { desktopCommand } = await import("../src/desktop/intents.js");
  const kept = /private val yes = setOf\(([^)]+)\)/.exec(kotlin("Listening.kt"))?.[1]?.match(/"([^"]+)"/g)?.map((word) => word.slice(1, -1)) ?? [];
  const source = /\(\?:(sim\|[^)]+)\)\$/.exec(readFileSync("src/desktop/intents.ts", "utf8"))?.[1]?.split("|") ?? [];
  assert.ok(source.length > 5);
  for (const phrase of source) {
    assert.deepEqual(desktopCommand(phrase), { kind: "answer", yes: true });
    assert.ok(phrase.split(" ").some((word) => kept.includes(word)), phrase);
  }
  // The words and the numbers are the web's.
  const { defaultWakeWords } = await import("../src/web/voice-listening.js");
  const { vadDefaults } = await import("../src/web/voice-vad.js");
  const listening = kotlin("Listening.kt");
  const words = /val words = listOf\(([^)]+)\)/.exec(listening)?.[1]?.match(/"([^"]+)"/g)?.map((word) => word.slice(1, -1));
  assert.deepEqual(words, [...defaultWakeWords]);
  assert.ok(listening.includes(`probability >= ${vadDefaults.positive}f`) && listening.includes(`probability < ${vadDefaults.negative}f`));
  assert.ok(listening.includes(`FRAME_MS >= ${vadDefaults.minSpeechMs}`));
  // The web's own model file, checked by its sum in the app's build.
  const sum = createHash("sha256").update(readFileSync("web/public/models/silero_vad_16k_op15.onnx")).digest("hex");
  assert.ok(readFileSync("android-link/android/app/build.gradle", "utf8").includes(sum));
});

test("Falar com o VOID has an icon of its own, for the Edge panel, and a shortcut on the app's icon", () => {
  const root = "android-link/android/app/src/main/";
  const alias = /<activity-alias[\s\S]*?<\/activity-alias>/.exec(readFileSync(root + "AndroidManifest.xml", "utf8"))?.[0] ?? "";
  assert.match(alias, /targetActivity="\.ListenActivity"/);
  assert.match(alias, /category\.LAUNCHER/);
  const shortcuts = readFileSync(root + "res/xml/shortcuts.xml", "utf8");
  assert.deepEqual([...shortcuts.matchAll(/shortcutId="([^"]+)"/g)].map(([, id]) => id), ["talk", "open_void", "show_bubble"]);
  assert.match(shortcuts, /targetClass="com\.voidai\.link\.TalkIcon"/);
  // What the panel is opened with is never read: another app cannot put words in it.
  assert.doesNotMatch(readFileSync(root + "java/com/voidai/link/ListenActivity.kt", "utf8"), /getStringExtra|intent\.(data|extras)|getIntent/);
});

test("the bubble's core moves with the numbers of the web's core", async () => {
  const { coreParams, dockedOff } = await import("../web/app/particle-core.ts");
  const kotlin = readFileSync("android-link/android/app/src/main/java/com/voidai/link/MiniCore.kt", "utf8");
  const order = ["R", "spread", "spin", "bright", "breathe", "audio", "swirl", "burst", "ripple", "jitter", "size", "pull"] as const;
  const web = { OFF: dockedOff, LISTEN: coreParams.listen, THINK: coreParams.think, SPEAK: coreParams.speak, ERROR: coreParams.error };
  for (const [name, params] of Object.entries(web)) {
    const numbers = new RegExp(name + "\\(([^)]+)\\)").exec(kotlin)?.[1]?.split(",").map(parseFloat);
    assert.deepEqual(numbers, order.map((key) => params[key]), name);
  }
});

test("the talk is quiet: the panel only opens when asked or when a button is needed, and rest draws no frames", () => {
  const root = "android-link/android/app/src/";
  const kotlin = (name: string) => readFileSync(root + "main/java/com/voidai/link/" + name, "utf8");
  const talk = kotlin("ListenActivity.kt");
  assert.match(talk, /card = LinearLayout\(this\)\.apply \{\s+visibility = View\.GONE/);
  // The core's tap, the core's swipe, the caption's tap, and the missing permission.
  assert.equal(talk.match(/(?<!fun )expand\(\)/g)?.length, 4);
  assert.match(kotlin("CoreView.kt"), /if \(!seen \|\| \(core\.mode == MiniCore\.Mode\.OFF && at > restAt\)\) \{ running = false; return \}/);
  // The measuring door exists only in the debug build, and only for adb.
  assert.match(readFileSync(root + "debug/AndroidManifest.xml", "utf8"), /MoodReceiver"[^>]*android:permission="android\.permission\.DUMP"/);
  assert.doesNotMatch(readFileSync(root + "main/AndroidManifest.xml", "utf8"), /MoodReceiver/);
});

test("the VOID as the default assistant: only the system connects, no microphone, no screen contents, nothing before unlocking", () => {
  const root = "android-link/android/app/src/main/";
  const manifest = readFileSync(root + "AndroidManifest.xml", "utf8");
  const declared = (name: string) => new RegExp(`<(service|activity)\\s[^>]*android:name="\\.${name}"[^>]*>`, "s").exec(manifest)?.[0] ?? "";
  for (const name of ["AssistantService", "AssistantSessionService"]) {
    assert.match(declared(name), /android:permission="android\.permission\.BIND_VOICE_INTERACTION"/, name);
  }
  // A recognizer offered to other apps could take the phone's dictation over: ours is only a name.
  assert.match(declared("NoRecognition"), /android:exported="false" \/>/);
  const intentFilters = manifest.slice(0, manifest.indexOf("<queries>"));
  assert.doesNotMatch(intentFilters, /android\.speech\.RecognitionService/);
  // What Android demands to list an app as an assistant.
  const info = readFileSync(root + "res/xml/assistant.xml", "utf8");
  for (const needed of ["AssistantSessionService", "NoRecognition", 'supportsAssist="true"', 'supportsLaunchVoiceAssistFromKeyguard="false"']) assert.ok(info.includes(needed), needed);
  const code = readFileSync(root + "java/com/voidai/link/Assistant.kt", "utf8");
  assert.match(code, /setDisabledShowContext\(NO_SCREEN\)/);
  assert.match(code, /NO_SCREEN = VoiceInteractionSession\.SHOW_WITH_ASSIST or VoiceInteractionSession\.SHOW_WITH_SCREENSHOT/);
  assert.doesNotMatch(code, /onHandleAssist|onHandleScreenshot|DeviceSpeech/);
  assert.match(code, /if \(locked\) UnlockActivity::class\.java else ListenActivity::class\.java/);
  assert.doesNotMatch(readFileSync(root + "java/com/voidai/link/ListenActivity.kt", "utf8"), /setShowWhenLocked/);
});

test("the secretary's reminders: the contract's words, nothing in the log, no text on the lock screen, and apart from the pause", () => {
  const root = "android-link/android/app/src/main/";
  const kotlin = (name: string) => readFileSync(root + "java/com/voidai/link/" + name, "utf8");
  const manifest = readFileSync(root + "AndroidManifest.xml", "utf8");
  assert.match(kotlin("Link.kt"), /if \(able\) put\("secretary", 1\)/, "the VOID counts on this phone only when a reminder would appear");
  assert.equal(kotlin("Link.kt").match(/post\("hello"/g)?.length, 1, "every hello says it");
  assert.match(kotlin("VoidMessagingService.kt"), /\["wake"\] == "secretary"\) Reminders\(this\)\.sync\(\)/);
  for (const name of ["Secretary.kt", "Reminders.kt"]) assert.doesNotMatch(kotlin(name), /Log\.|println|paused/, name);
  // Off by default; without it, what comes with the phone locked has no text, and what came before does not show there.
  assert.match(kotlin("LinkState.kt"), /getBoolean\("reminders_open", false\)/);
  assert.match(kotlin("Reminders.kt"), /setContentText\(if \(blind\) "Toque para ver\." else card\.text\)/);
  assert.match(kotlin("Reminders.kt"), /if \(open \|\| blind\) NotificationCompat\.VISIBILITY_PUBLIC else NotificationCompat\.VISIBILITY_SECRET/);
  assert.match(kotlin("Reminders.kt"), /setAlarmClock\(/);
  assert.match(manifest, /USE_EXACT_ALARM" \/>/);
  for (const name of ["ReminderReceiver", "ReminderJob", "ReminderActivity"]) assert.match(manifest, new RegExp(`name="\\.${name}"\\s+android:exported="false"`), name);
  for (const event of ["BOOT_COMPLETED", "MY_PACKAGE_REPLACED"]) assert.equal(manifest.match(new RegExp("action\\." + event, "g"))?.length, 2, event);
});
