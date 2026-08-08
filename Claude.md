# Ciencia Hoy — agregador abierto de ciencia

## Objetivo
Web estática, gratuita y sin mantenimiento que muestra artículos científicos y
noticias, con filtros por categoría y fecha. Se actualiza sola cada mes.

## Stack (no cambiar sin preguntar)
- Astro 5 + TypeScript, `output: 'static'`
- Tailwind CSS v4
- Sin backend, sin base de datos, sin variables de entorno secretas
- Datos en JSON versionado: `src/data/items/YYYY-MM.json` + `src/data/index.json`
- Deploy: GitHub Pages vía GitHub Actions

## Categorías (fijas)
informatica, matematicas, fisica, biologia, quimica, astronomia,
ciencia-datos, neurociencia, ciencias-tierra

## Fuentes (todas sin API key)
- arXiv API: http://export.arxiv.org/api/query  (máx 1 req/3s, respetar)
- OpenAlex: https://api.openalex.org/works  (añadir ?mailto= para polite pool)
- bioRxiv: https://api.biorxiv.org/details/biorxiv/{desde}/{hasta}
- Europe PMC REST
- RSS de noticias: Quanta Magazine, Phys.org, ScienceDaily, Nature News

## Modelo de datos (interfaz Item)
id, tipo ('paper'|'noticia'), titulo, resumen (máx 1200 car.), autores[],
categorias[], fecha (ISO), fuente, url, doi?, score (0-100)

## Reglas de contenido
- Guardar SOLO metadatos abiertos: título, resumen/abstract, autores, enlace.
- NUNCA copiar el texto completo del artículo original.
- "Leer completo" = panel de detalle con el resumen + enlace al original.
- Mostrar siempre la licencia y la fuente de cada ítem.

## Reglas de código
- Cero dependencias pesadas. Filtrado en cliente con JS vanilla.
- El script de ingesta debe ser tolerante a fallos: si una fuente cae,
  se registra el error y se continúa con las demás. Nunca romper el build.
- Deduplicar por DOI y por título normalizado.
- Conservar 18 meses de datos; borrar shards más antiguos.
- Ejecutar `npm run build` antes de dar una tarea por terminada.

## Diseño
Moderno, denso en información pero respirable. Modo oscuro por defecto con
toggle. Tipografía de sistema. Sin librerías de UI ni animaciones pesadas.
Objetivo: Lighthouse > 95 y first paint < 1s.

## Marca
- Nombre: Cheeking (siempre así, con C mayúscula)
- Dominio/repo: cheeking
- Tagline: "Ciencia, sin ruido"
- Color primario: #0F766E (teal-700). Acento claro: #CCFBF1. En modo oscuro
  el primario pasa a #2DD4BF para mantener el contraste sobre fondo oscuro.
- Logo: lupa que guiña un ojo. Los SVG están en `public/` — no rediseñarlos,
  solo reutilizarlos. Variante completa (con sonrisa) para header y OG;
  variante simplificada (sin sonrisa) para favicon ≤32px.
- El teal del logo es el color de acento de toda la interfaz: chips de
  categoría activos, foco de teclado, enlaces.