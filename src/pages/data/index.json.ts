import type { APIRoute } from "astro";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Sirve src/data/index.json tal cual como asset estático en /data/index.json.
// output: 'static' pre-renderiza esto una vez en build, así que en runtime
// el navegador hace un fetch normal a un JSON ya generado (sin servidor).
export const GET: APIRoute = async () => {
  const filePath = path.join(process.cwd(), "src", "data", "index.json");
  const content = await readFile(filePath, "utf8");
  return new Response(content, {
    headers: { "Content-Type": "application/json" },
  });
};
