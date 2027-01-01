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

it("can be put on a phone's Home Screen, with its own name and picture", () => {
  const page = read("index.html");
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  expect(page).toContain('rel="manifest" href="/manifest.webmanifest"');
  expect(read("vercel.json")).toContain("manifest-src 'self'"); // else the browser may not read it
  expect(manifest).toMatchObject({ name: "Helm", start_url: "/", display: "standalone" });
  const picture = page.match(/rel="apple-touch-icon" href="([^"]+)"/)![1];
  for (const path of [picture, ...manifest.icons.map((icon: { src: string }) => icon.src)]) {
    const file = readFileSync(new URL(`../public${path}`, import.meta.url));
    expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([512, 512]); // a PNG's width and height
  }
});

it("lets every text grow with the browser's own font size", () => {
  const style = read("src/style.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const fonts = [...style.matchAll(/(?<![\w-])font(?:-size)?:\s*([^;}]+)/g)].map((match) => match[1]);
  const sizes = [...style.matchAll(/([\d.]+)rem\/[\d.]/g)].map((match) => Number(match[1]));
  expect(fonts.length).toBeGreaterThan(20);
  expect(fonts.filter((font) => /\dpx/.test(font))).toEqual([]);
  expect(fonts[0]).toMatch(/^100%\//); // the page's own size, which all the others follow
  expect(Math.min(...sizes)).toBe(0.875); // nothing is smaller
});
