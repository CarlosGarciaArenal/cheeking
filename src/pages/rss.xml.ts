import type { APIRoute } from "astro";
import { readFile } from "node:fs/promises";
import path from "node:path";

// RSS propio: los ítems de mayor score del último mes con shard disponible.
// Se genera en build a partir de los mismos JSON versionados que sirve la
// app, sin tocar el pipeline de ingesta.
const RSS_ITEM_COUNT = 30;

interface IndexEntry {
  id: string;
  titulo: string;
  fecha: string;
  url: string;
  score: number;
}

interface IndexFile {
  meses: string[];
  items: IndexEntry[];
}

interface ShardItem {
  id: string;
  resumen: string;
}

interface ShardFile {
  items: ShardItem[];
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]!));
}

export const GET: APIRoute = async ({ site }) => {
  const base = site!.toString();
  const dataDir = path.join(process.cwd(), "src", "data");

  const index: IndexFile = JSON.parse(await readFile(path.join(dataDir, "index.json"), "utf8"));
  const latestMonth = index.meses[index.meses.length - 1];
  const shard: ShardFile = JSON.parse(await readFile(path.join(dataDir, "items", `${latestMonth}.json`), "utf8"));
  const resumenById = new Map(shard.items.map((it) => [it.id, it.resumen]));

  const topItems = index.items
    .filter((it) => it.fecha.slice(0, 7) === latestMonth)
    .sort((a, b) => b.score - a.score)
    .slice(0, RSS_ITEM_COUNT);

  const itemsXml = topItems
    .map((it) => {
      const resumen = resumenById.get(it.id) ?? "";
      const pubDate = new Date(it.fecha).toUTCString();
      return `    <item>
      <title>${escapeXml(it.titulo)}</title>
      <link>${escapeXml(it.url)}</link>
      <guid isPermaLink="false">${escapeXml(it.id)}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${escapeXml(resumen)}</description>
    </item>`;
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Cheeking — Ciencia, sin ruido</title>
    <link>${base}</link>
    <description>Los ítems de mayor puntuación del último mes en Cheeking, agregador abierto de artículos científicos y noticias.</description>
    <language>es</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${itemsXml}
  </channel>
</rss>
`;

  return new Response(xml, { headers: { "Content-Type": "application/xml" } });
};
