import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Compares two hashes in constant time. */
export const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

/** Lets a request through only with `Authorization: Bearer <token>`. */
export function requireToken(token: string): MiddlewareHandler {
  const expected = sha256(token);
  return async (c, next) => {
    const given = /^Bearer +(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    if (!sameHash(sha256(given), expected)) throw new HTTPException(401, { message: "Missing or wrong token." });
    await next();
  };
}
