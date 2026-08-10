# Registro de decisiones

Cada entrada documenta un problema real que apareció durante el desarrollo,
qué se consideró, qué se decidió y qué consecuencia tiene esa decisión hoy.
El objetivo es que, dentro de meses, nadie (ni el autor original) tenga que
reconstruir el razonamiento leyendo diffs de git.

Orden cronológico aproximado, de la ingesta hacia la interfaz.

---

## Cuotas por subcategoría frente a cap global por categoría

**Problema observado.** El cap de ~150 ítems por categoría y mes
(`MAX_PER_CATEGORY`) se aplicaba ordenando todo el pool de la categoría por
`score` y cortando en 150. En `informatica`, con 16 subcategorías de tamaño
muy distinto, esto significaba que `ia-y-aprendizaje-automatico` (pool enorme,
scores altos) se comía prácticamente todo el cap, y subcategorías con pool
pequeño pero real — `bases-de-datos`, `computacion-cuantica` — se quedaban
sin un solo ítem aunque hubiera candidatos de sobra para llenarlas.

**Opciones consideradas.**
1. Subir `MAX_PER_CATEGORY` para que quepa más de todo. No resuelve el
   problema (las subcategorías grandes siguen dominando proporcionalmente) y
   además contradice el límite de 150/categoría acordado para el proyecto.
2. Cap independiente por subcategoría, sin tocar el global. Rompe la
   invariante "como mucho 150 ítems de `informatica` al mes".
3. Reservar una cuota fija por subcategoría dentro del mismo cap de 150, y
   rellenar el resto con los mejores globales.

**Decisión tomada.** Opción 3: `QUOTA_PER_SUBCATEGORIA = 8`. Antes de
rellenar el cap con los mejores ítems globales de la categoría, cada
subcategoría definida se reserva hasta sus 8 mejores ítems por score (que no
estén ya reservados por otra). El resto del cap (150 menos lo reservado) se
rellena con los mejores ítems globales, reservados o no.

**Consecuencia.** Ninguna subcategoría con pool real queda a cero solo por
competir con una subcategoría más popular. El coste es que una subcategoría
gigante como IA pierde hasta 8 plazas frente a lo que tendría con cap puro
por score — se considera un coste aceptable a cambio de que los filtros de
subcategoría sean útiles para todas, no solo para las tres o cuatro grandes.
`logSubcategoryPools` (en `scripts/fetch.mjs`) imprime el pool pre-cap de
cada subcategoría en cada ingesta, precisamente para poder distinguir "esta
subcategoría tiene pocos ítems porque el cap los corta" de "la ingesta
genuinamente no encuentra más".

---

## Fusión de cs.AI y cs.LG en una sola subcategoría

**Problema observado.** Las subcategorías `inteligencia-artificial` (de
`cs.AI`) y `aprendizaje-automatico` (de `cs.LG`) existían como filtros
separados, pero en la práctica arXiv usa ambos códigos casi indistintamente
para el mismo tipo de papers modernos (casi todo lo que hoy es "IA" es
también "machine learning", y viceversa). El resultado eran dos filtros que
devolvían listas casi idénticas — distinción sin diferencia real para quien
filtra.

**Opciones consideradas.**
1. Dejarlas separadas y aceptar el solape.
2. Fusionarlas en una sola subcategoría (`ia-y-aprendizaje-automatico`).
3. Elegir una sola categoría "ganadora" y descartar la otra.

**Decisión tomada.** Opción 2. `cs.AI`, `cs.LG`, `cs.MA`, `cs.NE`, `stat.ML`
y `cs.IR` mapean todos a la misma subcategoría `ia-y-aprendizaje-automatico`
(ver `ARXIV_SUBCATEGORY_MAP` en `scripts/taxonomy.mjs`).

**Consecuencia.** Un solo filtro, más grande y más útil, en vez de dos casi
redundantes. Es, con diferencia, la subcategoría más poblada de
`informatica` — la cuota por subcategoría (ver entrada anterior) existe en
parte para que esto no aplaste al resto.

---

## Consultas por categoría de arXiv frente a wildcard `cs.*`

**Problema observado.** La primera versión consultaba arXiv con comodines
(`cat:cs.*`, `cat:math.*`...) en una sola petición por categoría propia, con
un único `max_results` compartido entre todos los subcampos de arXiv que caen
bajo ese comodín. El subcampo con más volumen (p. ej. `cs.LG` dentro de
`cs.*`) se comía el cupo entero, y subcampos pequeños (`cs.DB`, `cs.AR`...)
casi nunca aparecían en los resultados aunque tuvieran papers ese mes.

**Opciones consideradas.**
1. Subir `max_results` del comodín lo suficiente para que quepa de todo.
   Poco práctico: multiplicaría el tamaño de cada respuesta XML sin
   garantizar cobertura — seguiría dependiendo del orden de `submittedDate`
   dentro del comodín.
2. Consultar cada código de categoría arXiv individualmente
   (`cat:cs.AI`, `cat:cs.AR`, `cat:cs.CV`... por separado), cada uno con su
   propio `max_results`.

**Decisión tomada.** Opción 2 (`ARXIV_QUERY_GROUPS.perCategory` en
`scripts/fetch.mjs`), para las categorías con subcampos muy desiguales
(`informatica`, `matematicas`, `fisica`, `biologia`). El resto de categorías
(`quimica`, `astronomia`, `ciencia-datos`, `neurociencia`, `ciencias-tierra`)
siguen usando el modo `combined` (comodín en una sola petición) porque no
presentan ese problema de subcampo dominante, o porque tocarlas no aportaba
nada.

**Consecuencia.** Cobertura real de subcampos pequeños — es lo que hace
posible que existan subcategorías como `bases-de-datos` con contenido. El
coste directo es el número de peticiones a arXiv: solo el grupo
`informatica` son ~42 peticiones individuales en vez de 1. Esto es la causa
directa de que el 429 sostenido de arXiv (ver más abajo) pasara de ser un
caso raro a ser esperable todos los meses, y motivó el disyuntor.

---

## La regla de cross-lists y por qué exige primaria en `cs.*` o `eess.*`

**Problema observado.** Un paper de matemáticas o física pura (categoría
primaria `math.CA`, `math.OC`...) que cross-listea incidentalmente a `cs.DC`
o `eess.SY` (porque menciona de pasada una herramienta computacional, no
porque su aportación sea de informática) se colaba en subcategorías como
`hpc-y-computacion-paralela` o `arquitectura-y-hardware` sin ser, en
absoluto, un paper de informática.

**Opciones consideradas.**
1. Ignorar cross-lists del todo para subcategorías, usar solo la primaria.
   Pierde cobertura real: muchos papers de informática legítimos sí llegan
   por cross-list (p. ej. primaria `cs.LG`, cross-list `cs.CV` — ambos son
   informática de verdad).
2. Aceptar cross-lists solo si la categoría primaria del paper pertenece ya
   al espacio de nombres de la categoría en cuestión (`cs.*` o `eess.*` para
   `informatica`).

**Decisión tomada.** Opción 2 — `ARXIV_CROSSLIST_NAMESPACES` en
`scripts/taxonomy.mjs`. Los cross-lists de un paper solo asignan subcategoría
de `informatica` si su categoría primaria ya empieza por `cs.` o `eess.`
(además de la salvedad ya existente de `ARXIV_DOMINANT_PRIMARY`, ver
`subcategoriasFromArxiv` en el mismo fichero).

**Consecuencia.** Un paper de matemáticas o física puro deja de aparecer
falsamente en subcategorías de informática por una mención incidental. El
coste es que algún cross-list genuino desde una primaria "vecina" no listada
(por ahora ninguna, porque el único caso real detectado era `math.*`/
`physics.*` → `cs.*`/`eess.*`) quedaría sin asignar — no se ha observado que
esto pierda cobertura real.

---

## Por qué `eess.SY` salió de `arquitectura-y-hardware`

**Problema observado.** `eess.SY` (Systems and Control) estaba mapeado a
`arquitectura-y-hardware` junto con `cs.AR`. Pero `eess.SY` es teoría de
control en un sentido muy amplio — control de sistemas dinámicos, robótica de
control, sistemas de energía — la mayoría de lo que cae ahí no tiene nada que
ver con arquitectura de hardware o circuitos.

**Opciones consideradas.**
1. Dejar `eess.SY` en `arquitectura-y-hardware` y aceptar el ruido.
2. Quitar `eess.SY` del mapeo de subcategorías (sigue contando para la
   categoría `informatica` a secas, solo deja de tener subcategoría propia
   asignada por este código).
3. Mapear `eess.SY` a una subcategoría nueva dedicada a sistemas de control.

**Decisión tomada.** Opción 2, sustituyendo `eess.SY` por `cs.ET` (Emerging
Technologies) en `arquitectura-y-hardware`. `cs.ET` encaja mejor con
"hardware emergente" que "teoría de control general". No se creó una
subcategoría de sistemas de control (opción 3) porque el volumen esperado no
lo justificaba frente a las 16 subcategorías ya existentes.

**Consecuencia.** `arquitectura-y-hardware` es hoy `{cs.AR, cs.ET}`. Papers
de `eess.SY` siguen contando como `informatica` (la categoría), simplemente
no reciben ninguna subcategoría por esta vía — a menos que también
cross-listeen a algo que sí mapee. `eess.SY` se sigue consultando en
`ARXIV_QUERY_GROUPS.informatica.perCategory`; solo cambió su mapeo de
subcategoría, no si arXiv lo consulta.

---

## El disyuntor de arXiv ante 429 sostenido

**Problema observado.** Consultar arXiv por categoría individual (ver más
arriba) implica decenas de peticiones seguidas por mes. En la práctica, tras
~50 peticiones consecutivas arXiv empieza a devolver HTTP 429 de forma
sostenida durante un buen rato — no un 429 aislado, sino una racha. Un
backoff corto (reintentar en unos segundos) no lo resuelve: cada reintento
durante la ventana de bloqueo es una petición más, que probablemente alarga
el propio bloqueo.

**Opciones consideradas.**
1. Backoff exponencial corto genérico (el que ya usa `fetchWithRetry` para
   timeouts). No sirve: la ventana de bloqueo de arXiv se mide en minutos,
   no en los pocos segundos que cubre un backoff exponencial corto.
2. Reducir drásticamente el número de peticiones (volver a comodines).
   Reintroduce el problema de cobertura de subcampos pequeños que motivó
   pasar a peticiones individuales.
3. Un disyuntor (circuit breaker): al detectar 429, esperar un enfriamiento
   largo y reintentar; si se repite varias veces seguidas, rendirse con el
   resto de arXiv para ese mes en vez de seguir insistiendo.

**Decisión tomada.** Opción 3 — `fetchArxivQueryWithCooldown` en
`scripts/fetch.mjs`. Al primer 429, espera 90s y reintenta una vez; si vuelve
a fallar, el enfriamiento se dobla (180s, hasta un tope de 300s). Al tercer
429 consecutivo (`ARXIV_CIRCUIT_BREAKER_THRESHOLD = 3`), el circuito se abre:
el resto de categorías de arXiv de ese mes se omiten sin más intentos, se
marca la fuente como fallida para ese mes, y la ingesta sigue con las otras 5
fuentes con normalidad. El circuito se reinicia entero al empezar cada mes.

**Consecuencia.** Un mes con 429 sostenido pierde cobertura de arXiv (parcial
o total, según cuánto avanzara antes de abrirse el circuito) en vez de dejar
el proceso de ingesta atascado reintentando indefinidamente. La verificación
de cordura en CI (`scripts/ci-sanity-check.mjs`) cuenta esto como fuente
fallida, así que un mes con arXiv muy mermado puede hacer saltar la alarma
de "demasiadas fuentes caídas" si coincide con algún otro fallo — ver
[MANTENIMIENTO.md](./MANTENIMIENTO.md).

---

## El tope de 30 segundos a cualquier `Retry-After`

**Problema observado.** `fetchWithRetry` respetaba el header `Retry-After` de
cualquier fuente al pie de la letra. OpenAlex, bajo throttle severo, llegó a
devolver `Retry-After: 36366` (más de 10 horas). El proceso de ingesta se
quedó colgado esperando ese tiempo — sin ningún error visible, CPU ~0%,
GitHub Actions reportando "Responding: true" durante horas hasta que algo
(el timeout del job) lo cortara.

**Opciones consideradas.**
1. Confiar siempre en `Retry-After` tal cual lo manda el servidor. Es lo que
   causó el problema.
2. Ignorar `Retry-After` del todo y usar siempre el backoff exponencial
   propio. Pierde la información real que el servidor está dando sobre
   cuánto throttling está aplicando.
3. Respetar `Retry-After`, pero con un tope máximo razonable.

**Decisión tomada.** Opción 3 — `MAX_RETRY_AFTER_MS = 30_000` en
`scripts/fetch.mjs`. Cualquier `Retry-After` recibido de cualquier fuente se
recorta a 30 segundos antes de esperarlo.

**Consecuencia.** Un servidor que pide horas de espera ya no cuelga la
ingesta en silencio: se espera como mucho 30s, y si sigue fallando después,
el mecanismo de reintentos normal (o el disyuntor, en el caso de arXiv) se
hace cargo. El coste es que, en el caso extremo de un throttle real de horas,
Cheeking seguirá reintentando antes de lo que el servidor pedía — se acepta
porque la alternativa (colgar el job) es mucho peor, y el propio timeout de
30 minutos del workflow (`update.yml`) actúa como red de seguridad adicional.

---

## El falso positivo de Europe PMC que se decidió no arreglar

**Problema observado.** La categorización por palabras clave de Europe PMC
(`categorizeByKeywords`) usaba, para todas las categorías, una lista
genérica de términos (`CATEGORY_KEYWORDS`) que pueden aparecer de pasada en
un abstract biomédico sin que el paper sea realmente de esa categoría — el
caso más flagrante era `informatica`: papers de imagenología médica o física
que mencionan "computer", "processor" o "quantum computing" al margen del
tema real del paper, etiquetados como informática por error.

**Opciones consideradas.**
1. Arreglar el problema para todas las categorías: crear una lista de frases
   estrictas (como se hizo para `informatica`) para cada una de las 9
   categorías.
2. Arreglarlo solo para `informatica` (el caso observado como más grave y
   frecuente en la práctica) y dejar el resto con la lista genérica.
3. Quitar la categorización extra por palabras clave del todo en Europe PMC,
   quedándose solo con la categoría de la consulta que trajo el resultado.

**Decisión tomada.** Opción 2. `INFORMATICA_KEYWORDS_STRICT` (frases como
"computer science", "operating system", "cybersecurity" en vez de "computer"
a secas) solo se aplica a `informatica`
(`categorizeByKeywords(texto, new Set(['informatica']))` en
`fetchEuropePmc`). El resto de categorías (`fisica`, `astronomia`,
`ciencia-datos`, etc.) siguen usando `CATEGORY_KEYWORDS` genérica para
categoría extra dentro de Europe PMC, con el mismo riesgo de falso positivo
por mención de pasada.

**Consecuencia.** Se corrige el caso más visible sin auditar y reescribir 8
listas de palabras clave más. Es un trade-off consciente: Europe PMC es,
según el propio criterio del proyecto (`CLAUDE.md`), la fuente de menor
confianza para categorización (nivel 3, "solo si hay coincidencia clara; ante
la duda, sin categoría/subcategoría"), así que un margen de error residual en
categorías extra secundarias se considera aceptable. Si en el futuro se
observa que esto genera ruido visible en alguna categoría concreta, el
arreglo es mecánico: añadir esa categoría al `Set` estricto y escribirle su
propia lista de frases, siguiendo el patrón de `INFORMATICA_KEYWORDS_STRICT`.

---

## El bucle infinito `renderAll` → `maybeEagerLoadForSearch` y cómo se rompió

**Problema observado.** Detectado en verificación manual con navegador real
(no en tests): al buscar texto, `renderAll()` llama a
`maybeEagerLoadForSearch()` para precargar los shards del rango de fechas
visible (necesario porque el índice no trae `resumen`, así que buscar en
resúmenes requiere los shards cargados). Esa función, tras cargar los shards
que faltaran, volvía a llamar a `renderAll()` para repintar con los nuevos
datos — que a su vez volvía a llamar a `maybeEagerLoadForSearch()`. Sin una
condición de parada, esto era un ciclo `renderAll → maybeEagerLoadForSearch →
renderAll → …` sin fin, consumiendo CPU sin parar con la pestaña
aparentemente "normal" (sin error, sin cuelgue visible del navegador).

**Opciones consideradas.**
1. No volver a llamar a `renderAll()` desde `maybeEagerLoadForSearch()`
   nunca, y aceptar que los ítems de los shards recién cargados no aparezcan
   hasta la siguiente acción del usuario. Rompe la función: para eso existe,
   para que la búsqueda encuentre coincidencias en resúmenes de shards que
   aún no estaban cargados.
2. Cortar el ciclo comprobando, antes de recargar, si hay algo nuevo que
   cargar — si todos los meses relevantes ya están en caché, no hay ninguna
   razón para volver a renderizar.

**Decisión tomada.** Opción 2. `maybeEagerLoadForSearch` calcula primero qué
meses del rango visible **no** están ya en `shardCache`
(`missing = months.filter(m => !shardCache.has(m))`) y corta ahí mismo
(`if (missing.length === 0) return;`) si no hay ninguno. Solo si hay meses
genuinamente nuevos que cargar, espera a que carguen y llama a `renderAll()`
una vez. La segunda vez que se ejecuta tras esa recarga, todos los meses ya
están cacheados, `missing` sale vacío, y el ciclo termina ahí.

**Consecuencia.** La búsqueda por resumen sigue funcionando (precarga los
shards que hagan falta y repinta una vez), pero el ciclo tiene una condición
de parada garantizada: en el peor caso, un `renderAll` extra por cada mes
nuevo que entra en caché, nunca un bucle sin fin. Cualquier cambio futuro en
esta función debe conservar esa comprobación de "¿hay algo nuevo?" antes de
volver a disparar `renderAll()`.

---

## El snippet de 140 caracteres en el índice y el cambio de orden por defecto a "más reciente"

**Problema observado.** Con Lighthouse (perfil móvil por defecto, red y CPU
limitadas simuladas), el LCP (Largest Contentful Paint) de la portada medía
7+ segundos. La causa: el índice ligero no trae `resumen`, así que la
primera pintada con texto real de cada tarjeta esperaba a que cargara el
shard mensual completo (hasta 1.6MB sin comprimir) del mes de ese ítem — y,
con el orden por defecto "Relevancia" (por `score`, no por fecha), los
primeros ítems de la página solían repartirse entre dos meses distintos,
duplicando el peso a descargar antes de poder pintar nada.

**Opciones consideradas.**
1. Cambiar solo el orden por defecto a "Más reciente" (por fecha). Con este
   orden, la primera página cae casi siempre dentro de un único mes (un solo
   shard, no dos), pero el LCP seguía dependiendo de ese shard.
2. Añadir un fragmento corto del resumen (`snippet`, ~140 caracteres)
   directamente en `index.json`, para que la tarjeta tenga texto real desde
   el primer instante sin depender de ningún shard.
3. Ambas cosas a la vez.

**Decisión tomada.** Opción 3, aplicada en dos pasos porque el efecto de
cada una se midió por separado: primero el cambio de orden por defecto (de
`relevancia` a `fecha` — ver `parseStateFromUrl`/`syncStateToUrl` en
`src/scripts/app.ts`), después el `snippet` en el índice (`SNIPPET_MAX_CHARS
= 140` en `scripts/fetch.mjs`, generado en `rebuildIndex` a partir del
`resumen` de cada shard). El selector "Orden" de la interfaz sigue
permitiendo volver a "Relevancia" manualmente.

**Consecuencia.**
- `index.json` creció de ~131KB a ~233KB comprimido (gzip) — por debajo del
  límite de 500KB acordado para el proyecto, y el número que de verdad viaja
  por red (GitHub Pages sirve gzip automáticamente).
- Las tarjetas pintan título + fragmento de resumen real de inmediato, sin
  esperar ningún shard; el resumen completo sustituye al snippet in situ
  cuando el shard termina de cargar, sin salto de layout (el contenedor
  reserva la altura de 3 líneas desde el principio).
- Como efecto colateral positivo: la búsqueda por texto ahora también
  encuentra coincidencias en el snippet antes de que el shard cargue (ver
  `matches()` en `src/scripts/app.ts`) — antes de este cambio, buscar texto
  que solo estaba en el resumen (no en el título) no encontraba nada hasta
  que el shard relevante ya estuviera cacheado.
- El LCP bajó de 7+ s a ~4.3-4.9s (medido localmente, perfil móvil de
  Lighthouse) — mejora real, pero no suficiente por sí sola para cruzar el
  umbral de 95 en Performance. Ver la siguiente entrada.

---

## El 82 de Lighthouse: qué se intentó, por qué se paró ahí, y qué falta por verificar en producción

**Problema observado.** Tras las dos entradas anteriores (skeleton loaders +
snippet + orden por defecto), Performance en Lighthouse (perfil móvil, red y
CPU limitadas simuladas — el modo por defecto de la herramienta) se estabilizó
alrededor de 79-85/100 según la corrida, con Accesibilidad/Buenas
prácticas/SEO en 100/100/100 de forma consistente. El objetivo del proyecto
es >95 en las cuatro categorías.

**Opciones consideradas** (todas probadas y medidas, no solo teorizadas):
1. **`<link rel="preload">` del shard del mes más reciente**, para que
   empezara a descargarse en paralelo con `index.json` en vez de esperar a
   que el JS terminara de procesar el índice. Resultado: sin mejora medible
   una vez que el índice ya trae `snippet` (el shard preload competía por el
   mismo ancho de banda limitado con `index.json`, que pasó a ser el único
   recurso realmente crítico para el LCP) — se revirtió.
2. **Diferir el `fetch()` del shard con un `setTimeout(0)`** tras el primer
   pintado, para que Lighthouse no lo contara como parte de la ruta crítica.
   Resultado: sin cambio medible — se revirtió por no aportar nada a cambio
   de complejidad extra.
3. **Cargar los shards de la primera página en orden en vez de en paralelo**
   (el mes con más tarjetas primero) cuando la página abarca más de un mes.
   Resultado: sí ayudó, de forma modesta, en el escenario (ya poco frecuente
   tras el cambio de orden por defecto) en que la primera página aún
   necesita dos meses a la vez. Se mantuvo (`renderNextPage` en
   `src/scripts/app.ts`).
4. **Medir con throttling real de Chrome DevTools** (`--throttling-method=
   devtools`) en vez de la simulación por defecto de Lighthouse (Lantern),
   para descartar que el problema fuera un artefacto de la simulación.
   Resultado: peor puntuación aún (40/100) y más ruido entre corridas —
   confirma que el cuello de botella es real (bytes necesarios antes del
   primer texto grande), no un artefacto de cómo Lighthouse simula la red.

**Decisión tomada.** Aceptar ~80-85/100 en Performance como el resultado de
esta ronda de trabajo, documentarlo en vez de perseguir el número exacto con
más trucos de bajo nivel. Motivo: el suelo matemático es real, no un fallo
de implementación — con `index.json` (~233KB gzip) más el shard del mes más
reciente necesarios antes de que el navegador pueda pintar el resumen
completo de la mayoría de tarjetas, bajo el perfil móvil pesimista que usa
Lighthouse por defecto (banda ancha y CPU muy limitadas, simuladas), no hay
margen para llegar a 95 sin reducir aún más esos bytes — lo que exigiría
volver a tocar el tamaño del índice más allá de lo ya decidido, o cambiar de
raíz el modelo de carga (shards mensuales bajo demanda). Ninguna de las dos
cosas se consideró justificada solo para cerrar esta última brecha de
puntuación.

**Consecuencia.** Queda un hueco de verificación pendiente y explícito: **la
medición se hizo en local, contra `astro preview`, no contra el sitio
publicado de verdad en GitHub Pages.** GitHub Pages sirve gzip
automáticamente igual que el servidor local usado para medir, así que no se
espera una diferencia grande — pero no se ha confirmado corriendo Lighthouse
contra la URL real desplegada. Antes de decidir si esto merece más trabajo,
la siguiente ingesta/despliegue debería incluir una corrida de Lighthouse
contra `https://carlosgarciaarenal.github.io/cheeking/` para confirmar que
el número real coincide con lo medido en local (o es mejor, dado que un CDN
real como Fastly puede servir más rápido que un `astro preview` local bajo
throttling simulado).

---

Ver también: [ARQUITECTURA.md](./ARQUITECTURA.md) ·
[FUENTES.md](./FUENTES.md) · [MANTENIMIENTO.md](./MANTENIMIENTO.md) ·
[README](../README.md)
