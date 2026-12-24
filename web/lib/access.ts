import { createHash, timingSafeEqual } from "node:crypto";

export const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const hash = (text: string) => createHash("sha256").update(text).digest();

/** Compares secrets without the time it takes giving anything away. */
export const same = (given: string, expected: string) => timingSafeEqual(hash(given), hash(expected));

/** Lets a request through only with the server's API token. Otherwise returns the refusal. */
export function refusal(request: Request): Response | null {
  const expected = process.env.API_TOKEN;
  if (!expected) return reply(404, { error: "This is not set up." });
  const given = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  return same(given, expected) ? null : reply(401, { error: "Missing or wrong token." });
}
