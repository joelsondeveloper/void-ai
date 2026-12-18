import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { hudGalleryEnabled } from "../../../../src/web/hud-gallery";
import { HudGallery } from "./gallery";

export const metadata: Metadata = { title: "VOID · Kit HUD", robots: { index: false, follow: false } };

/** The HUD kit gallery, for development only (src/web/hud-gallery.ts says where it exists). */
export default async function Page() {
  await connection();
  if (!hudGalleryEnabled(process.env)) notFound();
  return <HudGallery/>;
}
