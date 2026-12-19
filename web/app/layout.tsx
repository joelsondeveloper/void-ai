import localFont from "next/font/local";
import type { ReactNode } from "react";
import "./tokens.css";
import "./styles.css";
import "./hud/hud.css";

// The two fonts of the approved prototype, self-hosted (the pages' policy is font-src 'self'): the latin subset of
// Fontsource 5.3.1, SIL Open Font License (web/app/fonts/OFL-*.txt). Read through --v-font-ui and --v-font-mono.
const grotesk = localFont({
  src: [
    { path: "./fonts/space-grotesk-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/space-grotesk-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/space-grotesk-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-space-grotesk",
  display: "swap",
});
const mono = localFont({
  src: [
    { path: "./fonts/jetbrains-mono-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/jetbrains-mono-latin-500-normal.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata = {
  title: "VOID · Singularity OS",
  description: "Estação pessoal de trabalho do VOID.",
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="pt-BR" className={grotesk.variable + " " + mono.variable}><body>{children}</body></html>;
}
