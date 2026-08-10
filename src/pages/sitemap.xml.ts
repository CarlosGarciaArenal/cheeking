import type { APIRoute } from "astro";

// Sitio pequeño (una página de resultados + "Acerca de"): un sitemap escrito
// a mano es más simple que añadir una dependencia solo para esto.
const PAGES = ["", "acerca/"];

export const GET: APIRoute = ({ site }) => {
  const base = site!.toString();
  const today = new Date().toISOString().slice(0, 10);

  const urls = PAGES.map(
    (p) => `  <url>\n    <loc>${base}${p}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`
  ).join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;

  return new Response(xml, { headers: { "Content-Type": "application/xml" } });
};
