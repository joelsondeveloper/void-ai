import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { hudGalleryEnabled } from "../../../../src/web/hud-gallery";
import { DisplayBench } from "./bench";

export const metadata: Metadata = { title: "VOID · Bancada de displays", robots: { index: false, follow: false } };

/** The display bench: the renderer's eval harness photographs DisplaySchema v2 here (same gate as /dev/hud). */
export default async function Page() {
  await connection();
  if (!hudGalleryEnabled(process.env)) notFound();
  return <DisplayBench/>;
}
