/** The server stopped accepting this browser's session: the login screen comes back. */
export const signedOutEvent = "void:signed-out";

/** fetch for the API: a 401 means there is no session any more, whoever asked. */
export async function api(input: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event(signedOutEvent));
  return response;
}
