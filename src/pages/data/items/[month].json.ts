import type { APIRoute, GetStaticPaths } from "astro";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const ITEMS_DIR = path.join(process.cwd(), "src", "data", "items");

// Enumera los shards mensuales disponibles (src/data/items/YYYY-MM.json) y
// genera una ruta estática /data/items/YYYY-MM.json por cada uno, para que
// el cliente pueda pedirlos bajo demanda (scroll infinito) sin servidor.
export const getStaticPaths: GetStaticPaths = async () => {
  const files = await readdir(ITEMS_DIR);
  return files
    .filter((f) => /^\d{4}-\d{2}\.json$/.test(f))
    .map((f) => ({ params: { month: f.replace(".json", "") } }));
};

export const GET: APIRoute = async ({ params }) => {
  const filePath = path.join(ITEMS_DIR, `${params.month}.json`);
  const content = await readFile(filePath, "utf8");
  return new Response(content, {
    headers: { "Content-Type": "application/json" },
  });
};
