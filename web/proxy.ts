import { NextResponse, type NextRequest } from "next/server";

const dev = process.env.NODE_ENV === "development";

/**
 * The Content-Security-Policy of the pages. Only scripts and styles carrying this request's nonce run (Next puts it
 * on its own); the API answers with its own policy.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = [
    "default-src 'self'",
    // Development only: React rebuilds server stacks with eval, and styles arrive as they are edited.
    // 'wasm-unsafe-eval' (voice plan, Phase 2): compiling WebAssembly, for the on-device VAD (onnxruntime-web). It does
    // not allow eval or new Function; the modules still come only from this origin (connect-src). docs/deploy.md.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}`,
    // Workers and worklets only from this origin or a blob it made ('strict-dynamic' alone would let a trusted script
    // start one from anywhere).
    "worker-src 'self' blob:",
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // The synthesized voice plays from a blob or a MediaSource.
    "media-src 'self' blob:",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    // The component preview is a frame served by the API.
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: "/((?!api/|_next/static|_next/image|icon.svg|favicon.ico).*)",
};
