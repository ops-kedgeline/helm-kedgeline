import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

// `npm run preview` serves the build with the same headers as Vercel, so a
// Content-Security-Policy mistake shows up here and not after a deploy.
const vercel = JSON.parse(readFileSync(new URL("./vercel.json", import.meta.url), "utf8")) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};
const everywhere = vercel.headers.find((h) => h.source === "/(.*)")!.headers;

/** `npm run dev` also runs the functions in api/, with the variables in web/.env.local. */
const functions: Plugin = {
  name: "vercel-functions",
  configureServer(server) {
    Object.assign(process.env, loadEnv("development", server.config.root, ""));
    server.middlewares.use(async (req, res, next) => {
      const name = /^\/api\/(\w+)$/.exec(req.url ?? "")?.[1];
      if (!name) return next();
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const { default: handler } = await server.ssrLoadModule(`/api/${name}.ts`);
        const answer: Response = await handler.fetch(new Request(`http://localhost${req.url}`, {
          method: req.method,
          headers: { authorization: req.headers.authorization ?? "" },
          body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
        }));
        res.writeHead(answer.status, { "Content-Type": "application/json" }).end(await answer.text());
      } catch (error) {
        next(error);
      }
    });
  },
};

export default defineConfig({
  plugins: [react(), functions],
  server: { fs: { allow: [".", "../shared"] } },
  preview: { headers: Object.fromEntries(everywhere.map((h) => [h.key, h.value])) },
  test: {
    env: { VITE_API_URL: "" },
    environment: "happy-dom",
    include: ["test/**/*.test.{ts,tsx}"],
    testTimeout: 20_000, // GitHub's machines are several times slower than a laptop
    // A new function without a test fails the run.
    coverage: { include: ["src/**", "api/**", "lib/**"], exclude: ["src/main.tsx", "**/*.d.ts"], reporter: ["text"], thresholds: { functions: 95 } },
  },
});
