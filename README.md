# Cheeking

**Ciencia, sin ruido.**

Cheeking es un agregador abierto de artículos científicos y noticias de
ciencia. Recopila metadatos públicos (título, resumen, autores, enlace) de
seis fuentes abiertas, los clasifica por categoría y deja filtrarlos por
categoría, tipo, fecha y búsqueda de texto — sin cuentas, sin rastreo, sin
anuncios y sin servidor: es una web estática que se actualiza sola una vez
al mes y se sirve gratis desde GitHub Pages.

🔗 **Sitio publicado:** https://carlosgarciaarenal.github.io/cheeking/

![Captura de Cheeking: grid de tarjetas de artículos y noticias, con chips de categoría y buscador en la cabecera](./docs/screenshot.png)

## Qué guarda y qué no

Solo metadatos abiertos — título, resumen/abstract, autores, enlace al
original. Cheeking **nunca** copia el texto completo de ningún artículo o
noticia; "Leer completo" abre un panel con el resumen y un enlace a la
fuente. Cada ítem muestra su fuente y, cuando se conoce, su licencia.

Detalle de qué es cada fuente, con qué licencia trae sus metadatos y qué
rarezas tiene cada una: [docs/FUENTES.md](./docs/FUENTES.md).

## Levantarlo en local

Requiere Node.js ≥ 22.12.0.

```sh
git clone https://github.com/CarlosGarciaArenal/cheeking.git
cd cheeking
npm install
npm run dev
```

Esto arranca el sitio en `http://localhost:4321/cheeking/` leyendo los datos
ya versionados en `src/data/` — no hace falta ejecutar la ingesta para
levantar el sitio en local, ya trae datos de ejemplo reales.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor de desarrollo con recarga en caliente. |
| `npm run build` | Construye el sitio estático en `dist/`. Ejecútalo antes de dar cualquier cambio por terminado. |
| `npm run preview` | Sirve `dist/` en local, tal cual quedaría publicado. |
| `npm run ingest -- YYYY-MM` | Ejecuta la ingesta de un mes concreto (`scripts/fetch.mjs`) y regenera `src/data/`. Sin argumento, ingesta el mes en curso. Ver [docs/MANTENIMIENTO.md](./docs/MANTENIMIENTO.md) para cuándo y cómo usarlo. |

En producción, la ingesta no se ejecuta a mano: corre sola el día 1 de cada
mes vía GitHub Actions (`.github/workflows/update.yml`), que ingesta el mes
anterior ya cerrado, verifica que el resultado tenga sentido
(`scripts/ci-sanity-check.mjs`) y, si todo va bien, commitea y dispara el
despliegue (`.github/workflows/deploy.yml`).

## Documentación

- **[docs/ARQUITECTURA.md](./docs/ARQUITECTURA.md)** — cómo encajan las
  piezas: diagrama del flujo completo, el modelo de datos `Item` campo a
  campo, por qué los datos se reparten en shards mensuales + un índice
  ligero, y por qué el filtrado es 100% en el navegador.
- **[docs/FUENTES.md](./docs/FUENTES.md)** — las 6 fuentes una por una: su
  endpoint, su límite de tasa, la licencia de sus metadatos y sus rarezas
  conocidas (RSS sin histórico, timeouts de bioRxiv, el `Retry-After` de
  más de 10h de OpenAlex, el 429 sostenido de arXiv...).
- **[docs/DECISIONES.md](./docs/DECISIONES.md)** — registro de por qué el
  proyecto es como es: cada decisión no obvia, con el problema que la
  motivó, qué se consideró y qué consecuencia tiene hoy.
- **[docs/MANTENIMIENTO.md](./docs/MANTENIMIENTO.md)** — qué hacer cuando la
  ingesta mensual falla, cómo relanzar un mes a mano, cómo añadir una fuente
  o una subcategoría nueva.

## Stack

Astro 5 + TypeScript (`output: 'static'`), Tailwind CSS v4, JS vanilla en el
cliente. Sin backend, sin base de datos, sin dependencias pesadas. Los
detalles y el porqué de cada elección están en `CLAUDE.md` y en
[docs/ARQUITECTURA.md](./docs/ARQUITECTURA.md).

## Licencia

El código de este repositorio está publicado bajo licencia [MIT](./LICENSE).

Esto cubre el código — **no** los metadatos agregados de terceros (títulos,
resúmenes, autores), que conservan la licencia de su fuente original. Ver
[docs/FUENTES.md](./docs/FUENTES.md) para la licencia de cada fuente.
