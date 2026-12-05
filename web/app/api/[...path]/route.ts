import { after } from "next/server";
import { webHandlerFromEnv } from "../../../../src/web/app";

/**
 * Every /api route, on the Node runtime (src/web/api.ts holds them). One function, so a turn, its event stream and its
 * stop button usually meet in the same instance; the database covers the times they do not.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The longest a Vercel Hobby function may run. A turn is cut earlier, with a partial answer (VOID_TURN_LIMIT_SECONDS). */
export const maxDuration = 300;

// What goes on after the response (the turn itself, the memory capture, usage records) keeps the function alive.
const handle = (request: Request) => webHandlerFromEnv((work) => after(work))(request);

export { handle as GET, handle as POST, handle as DELETE };
