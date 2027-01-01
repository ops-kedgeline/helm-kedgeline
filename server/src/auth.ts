import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Compares two hashes in constant time. */
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

/** Lets a request through only with `Authorization: Bearer` and one of these tokens. */
export function requireToken(...tokens: string[]): MiddlewareHandler {
  const expected = tokens.map(sha256);
  return async (c, next) => {
    const given = /^Bearer +(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    const hash = sha256(given);
    if (!expected.filter((one) => sameHash(hash, one)).length) throw new HTTPException(401, { message: "Missing or wrong token." });
    await next();
  };
}
