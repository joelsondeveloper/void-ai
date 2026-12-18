/**
 * Whether this server shows the HUD kit gallery (/dev/hud). Never on the Vercel production deployment; always in
 * `next dev`; in a production build only when VOID_HUD_GALLERY=1 (the browser tests, a local check). It also asks for the
 * login when the server has one.
 */
export function hudGalleryEnabled(env: Record<string, string | undefined>): boolean {
  if (env.VERCEL_ENV === "production") return false;
  if (env.NODE_ENV !== "production") return true;
  return env.VOID_HUD_GALLERY === "1";
}
