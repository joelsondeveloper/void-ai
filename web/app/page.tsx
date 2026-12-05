import { connection } from "next/server";
import { AuthGate } from "./auth-gate";

export default async function Page() {
  // Rendered per request: the Content-Security-Policy carries a fresh nonce (proxy.ts).
  await connection();
  return <AuthGate />;
}
