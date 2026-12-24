/**
 * What the voice diagnostics screen (Settings) shows about the browser: which browser it is, whether it is an in-app
 * browser (WhatsApp, Instagram…) that usually blocks the microphone, and what the page's Permissions-Policy allows.
 * Pure functions: the browser's own objects are passed in, so they can be tested without one.
 */

export type BrowserInfo = {
  /** "Chrome", "Safari", "Firefox", "Edge", "Samsung Internet", "app do VOID" or "desconhecido". */
  name: string;
  platform: "Android" | "iPhone/iPad" | "computador";
  /** The in-app browser the page was opened in ("WhatsApp", "Instagram"…), or empty. */
  embedded: string;
};

const embeddedBrowsers: Array<[RegExp, string]> = [
  [/Instagram/i, "Instagram"],
  [/FBAN|FBAV|FB_IAB|FBIOS/i, "Facebook"],
  [/WhatsApp/i, "WhatsApp"],
  [/Messenger|MessengerLite/i, "Messenger"],
  [/musical_ly|BytedanceWebview|TikTok/i, "TikTok"],
  [/Snapchat/i, "Snapchat"],
  [/Line\//i, "Line"],
  [/MicroMessenger/i, "WeChat"],
  [/Twitter/i, "X (Twitter)"],
  [/LinkedInApp/i, "LinkedIn"],
  [/GSA\//i, "app do Google"],
  [/Telegram/i, "Telegram"],
];

export function detectBrowser(userAgent: string): BrowserInfo {
  const ua = userAgent || "";
  const platform = /iPhone|iPad|iPod/i.test(ua) ? "iPhone/iPad" : /Android/i.test(ua) ? "Android" : "computador";
  let embedded = embeddedBrowsers.find(([pattern]) => pattern.test(ua))?.[1] ?? "";
  // The VOID's own Android app is not another app's browser.
  if (/ VoidApp\//.test(ua)) return { name: "app do VOID", platform, embedded: "" };
  // An Android WebView ("; wv)") is any app's own page viewer.
  if (!embedded && platform === "Android" && /; wv\)/.test(ua)) embedded = "navegador embutido de outro app";
  const name = /SamsungBrowser/i.test(ua) ? "Samsung Internet"
    : /Edg(e|A|iOS)?\//.test(ua) ? "Edge"
      : /Firefox|FxiOS/i.test(ua) ? "Firefox"
        : /CriOS|Chrome\//.test(ua) ? "Chrome"
          : /Safari\//.test(ua) ? "Safari" : "desconhecido";
  return { name, platform, embedded };
}

/**
 * The browser's speech recognition, or undefined where it must not be touched. Android's WebView (the VOID's app and
 * other apps' browsers) declares it with nothing behind: SpeechRecognition.available() makes it kill the page, and the
 * whole app with it. The VOID's app gives its own, over the phone's recognizer (web/app/app-shell.ts), and that one comes
 * first. Every use of SpeechRecognition goes through here.
 */
export function speechRecognitionOf<T>(scope: object, userAgent: string): T | undefined {
  const own = (scope as { voidSpeech?: T }).voidSpeech;
  if (own) return own;
  if (/Android/i.test(userAgent) && /; wv\)| VoidApp\//.test(userAgent)) return undefined;
  const browser = scope as { SpeechRecognition?: T; webkitSpeechRecognition?: T };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

/** What to do when the page runs inside another app's browser. */
export function embeddedAdvice(info: BrowserInfo): string {
  if (!info.embedded) return "";
  const target = info.platform === "iPhone/iPad" ? "o Safari" : "o Chrome";
  return `Esta página está aberta dentro de ${info.embedded}. Esses navegadores embutidos costumam bloquear o microfone e o reconhecimento de fala. ` +
    `Abra o menu (⋯ ou o ícone de compartilhar), escolha “Abrir no navegador” e use ${target}.`;
}

type PolicyLike = { allowsFeature(feature: string): boolean; features?(): string[] };

export type PolicyReport = { microphone: string; onDeviceSpeech: string; listed: string };

/** The effective Permissions-Policy of this page, for the features the voice depends on. */
export function describePolicy(policy: PolicyLike | undefined): PolicyReport {
  if (!policy) return { microphone: "não informado pelo navegador", onDeviceSpeech: "não informado pelo navegador", listed: "" };
  const listed = policy.features?.() ?? [];
  const state = (feature: string) => {
    try {
      // A feature the browser does not list is not controlled by any policy of this page.
      if (listed.length && !listed.includes(feature)) return "sem política (permitido)";
      return policy.allowsFeature(feature) ? "permitido" : "bloqueado";
    } catch { return "não informado pelo navegador"; }
  };
  return { microphone: state("microphone"), onDeviceSpeech: state("on-device-speech-recognition"), listed: listed.length ? listed.length + " recursos controlados" : "" };
}
