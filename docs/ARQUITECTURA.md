# Arquitectura

Este documento explica cómo encajan las piezas de Cheeking y, sobre todo,
**por qué** están montadas así. Si vienes de fuera del código, esto te da el
mapa antes de abrir un solo archivo.

Cheeking no tiene servidor ni base de datos. Es una tubería de una sola
dirección: un script de ingesta que corre una vez al mes escribe JSON
versionado en el propio repositorio, y una web estática (Astro) lee ese JSON
en el navegador del usuario. No hay backend que consultar, así que no hay
nada que mantener despierto ni que se pueda caer en producción.

## El flujo completo

```mermaid
flowchart TD
    subgraph Fuentes["6 fuentes externas (sin API key)"]
        A1[arXiv API]
        A2[OpenAlex API]
        A3[bioRxiv API]
        A4[medRxiv API]
        A5[Europe PMC API]
        A6["RSS: Quanta, Phys.org,
        ScienceDaily, Nature News"]
    end

    Cron["Cron: día 1 de cada mes, 06:00 UTC
    (.github/workflows/update.yml)"] -.dispara.-> Ingesta

    Fuentes --> Ingesta

    subgraph Ingesta["scripts/fetch.mjs YYYY-MM"]
        direction TB
        N["Normaliza cada fuente
        al modelo Item"]
        D["Deduplica global
        por DOI / título normalizado"]
        C["Categoriza: 9 categorías fijas
        + subcategorías (solo informática)"]
        S["Calcula score 0-100
        (prestigio + recencia + citas + cross-lists)"]
        Cap["Cap ~150 ítems/categoría,
        con cuota reservada por subcategoría"]
        N --> D --> C --> S --> Cap
    end

    Ingesta --> Shard[("src/data/items/YYYY-MM.json
    shard mensual, Item[] completo")]
    Shard --> Indice[("src/data/index.json
    índice ligero, 18 meses,
    sin resumen ni autores")]

    Shard --> Sanity["scripts/ci-sanity-check.mjs
    verificación de cordura"]
    Sanity -->|OK| Commit["git commit + push a main"]
    Sanity -->|"falla (mes raquítico o
    >2 fuentes caídas)"| Stop(["No se commitea:
    el sitio publicado no cambia"])

    Commit --> Build["astro build
    (.github/workflows/deploy.yml)"]
    Build --> Pages["GitHub Pages"]
    Pages --> Browser["Navegador del usuario:
    pide index.json, luego shards
    bajo demanda. Filtra en cliente."]
```

Léelo así: la mitad izquierda (fuentes → ingesta → JSON) corre **una vez al
mes**, en un runner de GitHub Actions, sin que ningún usuario esté mirando.
La mitad derecha (build → Pages → navegador) es lo que ve cualquiera que
visita el sitio, y no ejecuta ni una línea de la ingesta — solo lee ficheros
JSON ya generados.

Para el detalle de cada una de las 6 fuentes (endpoints, límites de tasa,
rarezas) ver [FUENTES.md](./FUENTES.md). Para el motivo de decisiones
puntuales dentro de este flujo (por qué el cap por cuota, por qué el
disyuntor de arXiv, etc.) ver [DECISIONES.md](./DECISIONES.md).

## El modelo de datos: `Item`

Todo lo que Cheeking guarda de un artículo o noticia es este objeto (definido
en `src/types.ts`, generado en `scripts/fetch.mjs`):

| Campo | Tipo | Obligatorio | Qué es y por qué |
|---|---|---|---|
| `id` | `string` | sí | Slug estable `fuente:clave` (p. ej. `arxiv:2508-01234`). Se genera a partir del DOI o del ID nativo de la fuente, nunca de un contador — así un reingesta del mismo mes no duplica ni desplaza IDs existentes. |
| `tipo` | `'paper' \| 'noticia'` | sí | Distingue papers (arXiv, OpenAlex, bioRxiv, medRxiv, Europe PMC) de noticias (los 4 RSS). Alimenta el filtro "Papers / Noticias" de la interfaz. |
| `titulo` | `string` | sí | Tal cual lo da la fuente, con entidades HTML decodificadas y espacios normalizados. |
| `resumen` | `string` | sí | Abstract o descripción, recortado a 1200 caracteres en un límite de palabra. **Nunca** es el texto completo del artículo — ver la regla de contenido en `CLAUDE.md`. Solo vive en el shard mensual, no en el índice. |
| `snippet` | `string` | sí | Los primeros ~140 caracteres de `resumen`, recortados igual (límite de palabra + `…`). Vive también en el índice ligero: es lo que permite pintar una tarjeta con texto real sin esperar a cargar el shard del mes. Ver la entrada correspondiente en [DECISIONES.md](./DECISIONES.md). |
| `autores` | `string[]` | sí (puede ser `[]`) | Lista de nombres tal cual los da la fuente. Las noticias RSS no traen autor estructurado, así que siempre es `[]` para `tipo: 'noticia'`. Solo vive en el shard, no en el índice. |
| `categorias` | `Categoria[]` | sí (≥1 tras el filtro de la ingesta) | Una o más de las 9 categorías fijas del proyecto (`informatica`, `matematicas`, `fisica`, `biologia`, `quimica`, `astronomia`, `ciencia-datos`, `neurociencia`, `ciencias-tierra`). Un ítem sin ninguna categoría asignable se descarta en la ingesta, no se guarda vacío. |
| `subcategorias` | `string[]` | sí (puede ser `[]`) | Genérico por diseño: cualquier categoría podría tenerlas, pero hoy solo `informatica` las define (16 subcategorías, ver `scripts/taxonomy.mjs`). Preferible vacío a una subcategoría equivocada — ver el criterio de confianza por fuente en `CLAUDE.md`. |
| `fecha` | `string` (ISO 8601) | sí | Fecha de publicación según la fuente. Determina en qué shard mensual vive el ítem (`fecha.slice(0,7)` = `YYYY-MM`). |
| `fuente` | `string` | sí | Nombre legible de la fuente (`"arXiv"`, `"OpenAlex"`, `"bioRxiv"`, `"medRxiv"`, `"Europe PMC"`, o el nombre del medio de noticias). |
| `url` | `string` | sí | Enlace al artículo/noticia original. Para papers con DOI, es `https://doi.org/<doi>`. |
| `doi` | `string \| undefined` | no | Normalizado (minúsculas, sin prefijo `https://doi.org/`). Es la clave primaria de deduplicación cuando existe. |
| `score` | `number` (0-100) | sí | Relevancia calculada — ver la fórmula en `scripts/fetch.mjs` (`computeScore`). Determina qué ~150 ítems por categoría sobreviven al cap mensual y el orden en "Relevancia". |
| `licencia` | `string \| undefined` | no | Licencia de los metadatos (no del texto completo), tal cual la reporta la fuente cuando la reporta. `"Ver fuente original"` cuando no se puede determinar. |

`IndexEntry` (lo que vive en `index.json`) es exactamente `Item` **sin**
`resumen` ni `autores` — esos dos campos son los que más pesan y solo hacen
falta cuando el usuario realmente abre el panel de detalle o cuando su
tarjeta ya está en pantalla.

## Shards mensuales vs. índice ligero

Cheeking reparte los datos en dos niveles porque cargarlo todo de golpe no
escala:

- **`src/data/items/YYYY-MM.json`** — un fichero por mes, con el `Item`
  completo (incluido `resumen` y `autores`) de todo lo que se ingestó ese
  mes. Se conservan los últimos 18 meses; el script de ingesta borra los más
  antiguos en cada corrida (`pruneOldShards` en `scripts/fetch.mjs`).
- **`src/data/index.json`** — un único fichero con **todos** los ítems de los
  18 meses conservados, pero sin `resumen` ni `autores` (solo `snippet`).
  Se reconstruye entero en cada ingesta a partir de los shards
  (`rebuildIndex`), nunca se edita a mano.

El navegador siempre carga `index.json` primero (es el único fichero que
necesita para pintar la lista completa, filtrarla y ordenarla). Los shards
mensuales se piden **bajo demanda**: cuando una tarjeta de un mes concreto
entra en pantalla (scroll infinito) o cuando el usuario abre su panel de
detalle. `src/scripts/app.ts` mantiene una caché en memoria por mes
(`shardCache`) para no repetir peticiones.

Esta separación es la razón por la que existe `snippet`: sin él, la tarjeta
no tenía ningún texto de resumen que mostrar hasta que su shard mensual
terminaba de cargar. Con `snippet` en el índice, el primer pintado ya es
texto real.

## Por qué el filtrado es en cliente

Todo el filtrado, búsqueda y ordenación (`src/scripts/app.ts`) ocurre en el
navegador sobre el `index.json` ya cargado — no hay ningún endpoint de
búsqueda ni parámetro que dispare una consulta al servidor. Tres motivos,
en orden de peso:

1. **No hay servidor.** El sitio es HTML/JS/JSON estático servido por GitHub
   Pages. Un buscador "de verdad" (con índice invertido, ranking, etc.)
   necesitaría un backend que consultar — justo lo que CLAUDE.md descarta
   explícitamente ("sin backend, sin base de datos").
2. **El volumen lo permite.** El índice completo de 18 meses pesa ~230 KB
   comprimido (gzip, que GitHub Pages sirve automáticamente). Cargarlo entero
   una vez y filtrar en memoria con JS vanilla es más rápido que un roundtrip
   de red por cada cambio de filtro — y con estos volúmenes (miles, no
   millones, de ítems) no hace falta más sofisticación que `Array.filter`.
3. **Estado en la URL sin esfuerzo.** Como el filtrado no depende de ninguna
   petición, sincronizar el estado de filtros con `history.replaceState` es
   trivial: la URL siempre refleja lo que hay en pantalla, sin coordinarla
   con ningún servidor.

El límite natural de este enfoque es el propio tamaño del índice: si algún
día crece mucho más allá de los 18 meses actuales, este diseño dejaría de
escalar y habría que revisarlo (paginación real del índice, o un backend de
búsqueda). Con los volúmenes actuales no hace falta.

---

Ver también: [FUENTES.md](./FUENTES.md) · [DECISIONES.md](./DECISIONES.md) ·
[MANTENIMIENTO.md](./MANTENIMIENTO.md) · [README](../README.md)
