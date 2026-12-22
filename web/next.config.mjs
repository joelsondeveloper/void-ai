import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Files the API reads at run time. The Next folder is web/, the code is in src/: paths are relative to web/.
const runtimeFiles = [
  "../src/conversation/personality.md",
  "../src/web/preview-worker.mjs",
  "../src/web/preview-frame.mjs",
  "../migrations/postgres/*.sql",
  // The component preview is bundled on demand with esbuild: its binary and what the two entry files import.
  "../node_modules/esbuild/**",
  "../node_modules/@esbuild/**",
  "../node_modules/react/**",
  "../node_modules/react-dom/**",
  "../node_modules/react-reconciler/**",
  "../node_modules/scheduler/**",
];

// Pages and files; their Content-Security-Policy is per request (proxy.ts), and the API sets its own headers.
const securityHeaders = Object.entries({
  "Referrer-Policy": "no-referrer",
  // The microphone and the on-device recognizer only for this origin; nothing else of the device.
  "Permissions-Policy": "microphone=(self), on-device-speech-recognition=(self), camera=(), geolocation=(), payment=(), usb=()",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  // Browsers ignore it over http, so it changes nothing on this computer.
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
}).map(([key, value]) => ({ key, value }));

/** @type {import("next").NextConfig} */
const config = {
  poweredByHeader: false,
  headers: async () => [
    { source: "/((?!api/).*)", headers: securityHeaders },
    // Voice models (web/public/models/), downloaded only when a voice flag asks for them: kept by the browser instead
    // of being asked for again on each visit. A model never changes under the same name (a new one gets a new file
    // name); onnxruntime's files carry no version in their name, so they are kept for a day and then revalidated.
    { source: "/models/:file*.onnx", headers: [{ key: "Cache-Control", value: "public, max-age=2592000" }] },
    { source: "/models/ort/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
  ],
  devIndicators: false,
  serverExternalPackages: ["esbuild"],
  outputFileTracingRoot: root,
  outputFileTracingIncludes: { "/api/\\[...path\\]": runtimeFiles },
  experimental: {
    externalDir: true,
    // src/ imports its own files as ".js", as TypeScript compiles them.
    extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".mjs": [".mts", ".mjs"] },
  },
};

export default config;
