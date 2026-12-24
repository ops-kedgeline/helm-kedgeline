// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

it("has every font and picture that the style sheet names, and takes none from elsewhere", () => {
  const named = [...read("src/style.css").matchAll(/url\("([^"]*)"\)/g)].map((match) => match[1]);
  expect(named.length).toBeGreaterThan(6);
  for (const path of named) {
    expect(path).toMatch(/^\/[a-z]/); // the Content-Security-Policy blocks other sites and data: addresses
    expect(existsSync(new URL(`../public${path}`, import.meta.url)), path).toBe(true);
  }
  expect(read("vercel.json")).toContain("font-src 'self'");
});
