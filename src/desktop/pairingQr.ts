import qrcode from "qrcode-generator";

/**
 * The QR the Painel de controle shows to pair a phone (docs/research/android-link.md, section 1). It holds the VOID's
 * address and a single-use code of 32 random characters (5 minutes); the Android app reads it, trades the code for
 * its device token and keeps the token in the Android Keystore. Nothing secret lives in the QR after it is used.
 */
export function pairingLink(origin: string, code: string): string {
  return `voidlink://pair?server=${encodeURIComponent(origin)}&code=${encodeURIComponent(code)}`;
}

/** The QR as rows of "1" (dark) and "0", drawn by the page as an SVG: no image, no script, no innerHTML. */
export function qrRows(text: string): string[] {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => code.isDark(row, col) ? "1" : "0").join(""));
}
