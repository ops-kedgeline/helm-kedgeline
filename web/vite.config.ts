import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `npm run preview` serves the build with the same headers as Vercel, so a
// Content-Security-Policy mistake shows up here and not after a deploy.
const vercel = JSON.parse(readFileSync(new URL("./vercel.json", import.meta.url), "utf8")) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};
const everywhere = vercel.headers.find((h) => h.source === "/(.*)")!.headers;

export default defineConfig({
  plugins: [react()],
  server: { fs: { allow: [".", "../shared"] } },
  preview: { headers: Object.fromEntries(everywhere.map((h) => [h.key, h.value])) },
  test: { environment: "happy-dom", include: ["test/**/*.test.{ts,tsx}"] },
});
