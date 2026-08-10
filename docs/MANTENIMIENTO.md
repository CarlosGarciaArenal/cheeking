# Mantenimiento

Guía operativa para cuando algo falla o hay que tocar la ingesta. Escrita
para poder actuar sin releer `scripts/fetch.mjs` entero primero.

## Cuando el workflow mensual falla

El workflow **"Actualización mensual"** (`.github/workflows/update.yml`)
corre solo, el día 1 de cada mes a las 06:00 UTC, e ingesta el mes anterior
(ya cerrado). Si falla, el sitio publicado **no se toca** — el paso de
verificación de cordura solo commitea si el mes ingestado parece sano, y el
despliegue (`deploy.yml`) solo se dispara si hubo commit. Un mes fallido es
invisible para quien visita el sitio; solo se nota si nadie revisa el
resultado del workflow.

1. Ve a la pestaña **Actions** del repositorio → **Actualización mensual** →
   la corrida en rojo.
2. Abre el resumen del run (el texto que aparece arriba de los pasos, no los
   logs) — lo escribe `scripts/ci-sanity-check.mjs` en
   `$GITHUB_STEP_SUMMARY` y trae, sin necesidad de abrir ningún log:
   - Total de ítems del mes, con el desglose crudos → deduplicados → finales.
   - Una tabla por fuente: OK/FALLO y cuántos ítems normalizó cada una.
   - Una tabla por categoría: cuántos ítems tiene cada una.
   - Si saltó alguna verificación de cordura, el motivo exacto.
3. Si el resumen no aparece (el job murió antes de llegar ahí), mira los
   logs del paso que falló — lo más probable es un timeout de red o un error
   no controlado en alguna fuente nueva (ver más abajo cómo se supone que
   deben fallar las fuentes).

## Qué significa cada verificación de cordura

`scripts/ci-sanity-check.mjs` corre justo después de la ingesta y decide si
se commitea el mes o no. Dos condiciones, cualquiera de las dos aborta (sale
con código 1, no se commitea nada):

- **El total del mes cae por debajo del 40% de la mediana histórica**
  (`MIN_RATIO_VS_MEDIAN = 0.4`). Compara el total de ítems del mes recién
  ingestado contra la mediana de todos los meses anteriores ya guardados. Si
  no hay histórico previo (primer mes), esta condición no puede saltar.
  - **Qué hacer si salta:** revisa la tabla "por fuente" del resumen. Si una
    o dos fuentes grandes fallaron ese mes (p. ej. el disyuntor de arXiv se
    abrió pronto, ver [DECISIONES.md](./DECISIONES.md)), es la explicación
    más probable y no hace falta más acción que la de la siguiente
    condición. Si todas las fuentes reportan OK pero el total es bajo de
    verdad, puede ser un mes genuinamente flojo (raro, pero posible) — en
    ese caso, valorar si tiene sentido bajar el umbral temporalmente o dejar
    el mes sin ingestar e investigar por qué las fuentes devolvieron menos.
- **Fallan más de 2 de las 6 fuentes** (`MAX_FAILED_SOURCES = 2`).
  - **Qué hacer si salta:** mira el campo `error` de cada fuente fallida en
    la tabla del resumen. Un error de red/timeout puntual normalmente se
    resuelve solo relanzando el mes a mano (ver siguiente sección) unas
    horas después. Si una fuente concreta lleva **varios meses seguidos**
    fallando, probablemente cambió su API (endpoint, formato de respuesta,
    límites de tasa) y hace falta mirar `scripts/fetch.mjs` para esa fuente
    específica — no es un problema transitorio.

Ninguna de las dos condiciones borra nada: el peor caso es que ese mes se
quede sin ingestar hasta que se relance a mano. "Un mes sin actualizar es
preferible a uno vacío o roto publicado" es la filosofía explícita del
script.

## Cómo relanzar un mes a mano

**Opción A — desde GitHub, sin tocar nada en local (la más simple):**

1. Actions → **Actualización mensual** → **Run workflow**.
2. Rellena el campo `month` con `YYYY-MM` (el mes que quieres reingestar o
   rellenar). Déjalo vacío para repetir el cálculo automático del mes
   anterior cerrado.
3. Lanza. Esto hace la ingesta, la verificación de cordura, y si pasa,
   commitea y dispara el despliegue — igual que la corrida automática.

Reingestar un mes que ya existe **sobrescribe** su shard
(`src/data/items/YYYY-MM.json`) entero con el resultado nuevo; no lo mezcla
con el anterior. Es la forma normal de corregir un mes que salió mal o de
rellenar un hueco.

**Opción B — en local, para poder inspeccionar antes de commitear:**

```sh
node scripts/fetch.mjs 2026-07          # ingesta ese mes en local
node scripts/ci-sanity-check.mjs 2026-07  # corre la misma verificación que CI
```

Esto escribe `src/data/items/2026-07.json`, regenera `src/data/index.json` y
deja `.ingest-summary.json` (no versionado) con el resultado máquina-legible
de la corrida — míralo o pásaselo a `ci-sanity-check.mjs` para reproducir
exactamente lo que haría CI. Si el resultado te convence, commitea y haz
push a `main` tú mismo (esto dispara `deploy.yml` directamente, sin pasar
por `update.yml`).

## Cómo añadir una fuente nueva

Sigue el patrón que ya usan las 6 fuentes en `scripts/fetch.mjs`:

1. Escribe una función `fetchNombre(year, month, refDate)` que devuelva un
   array de `Item` (ver el modelo de datos en
   [ARQUITECTURA.md](./ARQUITECTURA.md)). Reutiliza `fetchJsonRetry` /
   `fetchTextRetry` para las peticiones HTTP — dan reintentos, timeout y
   respeto acotado de `Retry-After` gratis (ver
   [DECISIONES.md](./DECISIONES.md) sobre por qué el tope de 30s importa).
2. Decide cómo categoriza: si la fuente tiene su propia taxonomía, un mapeo
   directo (como `ARXIV_CATEGORY_MAP` o `BIORXIV_CATEGORY_MAP`) es de más
   confianza que las palabras clave genéricas (`categorizeByKeywords`) — usa
   estas últimas solo como fuente única si no hay nada mejor, y con reservas
   ante la duda (ver el criterio de confianza en `CLAUDE.md`).
3. Añade su prestigio a `SOURCE_PRESTIGE` (0-1; afecta al `score`) y su
   nombre a `RSS_FEEDS`/donde corresponda.
4. Regístrala en `ingestMonth()` con `runSource('NombreFuente', stats, () =>
   fetchNombre(...))`, igual que las demás.
5. Si la fuente puede fallar en todas sus subconsultas sin lanzar error
   (como podía pasar antes con OpenAlex/Europe PMC/RSS, ver
   [DECISIONES.md](./DECISIONES.md)), asegúrate de que lanza cuando **todas**
   fallan — si no, `runSource` la marca como éxito con 0 ítems y la
   verificación de cordura de CI nunca se entera de que en realidad cayó.
6. Actualiza `MAX_FAILED_SOURCES` en `scripts/ci-sanity-check.mjs` si el
   número total de fuentes deja de ser 6 (el umbral de 2 está pensado como
   "menos de la mitad", no como número fijo).
7. Documéntala en [FUENTES.md](./FUENTES.md) (endpoint, límite de tasa,
   licencia, rarezas) y en la sección "Fuentes" de `CLAUDE.md`.

## Cómo añadir una subcategoría nueva

Las subcategorías son genéricas por diseño — hoy solo `informatica` las
define, pero el mecanismo funciona para cualquier categoría sin tocar
`scripts/fetch.mjs`:

1. Añade la subcategoría a `SUBCATEGORIES` en `scripts/taxonomy.mjs` (la
   entrada de la categoría que corresponda).
2. Si la fuente tiene una taxonomía nativa de alta confianza para esa
   categoría (como arXiv la tiene para `informatica`), añade las entradas
   correspondientes a `ARXIV_SUBCATEGORY_MAP` (y, si aplica, a
   `ARXIV_COMPOUND_RULES` para reglas que dependen de combinaciones de
   códigos, o a `ARXIV_CROSSLIST_NAMESPACES`/`ARXIV_DOMINANT_PRIMARY` si hace
   falta acotar cross-lists — ver [DECISIONES.md](./DECISIONES.md) para el
   porqué de esas dos).
3. Añade el mapeo de confianza media en `OPENALEX_SUBCATEGORY_MAP` (desde
   `concepts`/`display_name` de OpenAlex).
4. Añade palabras clave conservadoras en `KEYWORD_SUBCATEGORY_MAP` (confianza
   baja, para bioRxiv/medRxiv/Europe PMC/RSS) — solo términos inequívocos;
   ante la duda, no añadas la palabra.
5. Añade su etiqueta legible en `CATEGORY_LABELS`/`SUBCATEGORY_LABELS`
   (`src/lib/labels.ts`) para que aparezca en la interfaz.
6. No hace falta tocar `scripts/fetch.mjs`: las funciones
   `subcategoriasFromArxiv`/`subcategoriasFromOpenAlex`/
   `subcategoriasFromKeywords` son genéricas por categoría, y
   `capByCategory` reserva cuota (`QUOTA_PER_SUBCATEGORIA`) para cualquier
   subcategoría que aparezca en `SUBCATEGORIES`, automáticamente.
7. La próxima ingesta (o una reingesta manual de meses recientes, ver
   arriba) es la que hace que la subcategoría empiece a tener ítems — no
   aplica retroactivamente a shards ya escritos a menos que se reingesten.

## GitHub desactiva los cron en repos inactivos

GitHub Actions **desactiva automáticamente los workflows programados
(`schedule:`) tras 60 días sin actividad en el repositorio**. Cheeking se
sostiene solo mientras la ingesta mensual siga commiteando con éxito (cada
commit cuenta como actividad) — pero si el workflow falla dos o tres meses
seguidos sin que nadie lo note ni relance nada a mano, el repositorio puede
quedar sin actividad el tiempo suficiente para que GitHub apague el propio
cron que debería recuperarlo. Es un fallo silencioso sobre otro fallo
silencioso.

Si el sitio lleva mucho sin actualizarse y no hay ninguna corrida reciente
(ni exitosa ni fallida) en la pestaña Actions, lo primero que hay que
comprobar no es el código: es si el workflow sigue habilitado
(Actions → "Actualización mensual" — si está desactivado, GitHub lo indica
ahí mismo con la opción de reactivarlo). Reactivarlo y lanzarlo una vez a
mano (`workflow_dispatch`, ver arriba) también reinicia el contador de
inactividad.

---

Ver también: [ARQUITECTURA.md](./ARQUITECTURA.md) · [FUENTES.md](./FUENTES.md) ·
[DECISIONES.md](./DECISIONES.md) · [README](../README.md)
