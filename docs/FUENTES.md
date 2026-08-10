# Fuentes

Las 6 fuentes que consulta `scripts/fetch.mjs` una vez al mes. Todas son
APIs públicas sin API key. Para el porqué de decisiones concretas tomadas
alrededor de estas fuentes (disyuntor de arXiv, tope de Retry-After, etc.)
ver [DECISIONES.md](./DECISIONES.md).

## arXiv

- **Endpoint**: `http://export.arxiv.org/api/query`
- **Límite de tasa**: 1 petición cada 3 segundos como máximo (arXiv lo
  recomienda; el código lo fuerza a 3.1s de espaciado entre peticiones,
  `ARXIV_SPACING_MS`). No hace falta autenticación.
- **Licencia de los metadatos**: acceso abierto (arXiv.org). Se guarda como
  `"arXiv.org (acceso abierto)"`.
- **Rarezas conocidas**:
  - **429 sostenido tras ~50 peticiones seguidas.** No es un límite documentado
    por arXiv, es un comportamiento observado: tras varias decenas de
    peticiones consecutivas, arXiv empieza a devolver HTTP 429 de forma
    sostenida durante un buen rato, y un backoff corto no lo arregla (solo
    genera más peticiones durante la ventana de bloqueo, alargándola
    probablemente). Como Cheeking consulta arXiv **por categoría individual**
    en vez de con comodines (`cat:cs.AI`, `cat:cs.LG`... en vez de `cat:cs.*`
    de una tacada — ver [DECISIONES.md](./DECISIONES.md)), un solo mes puede
    disparar más de 100 peticiones solo para informática+matemáticas+física,
    y toparse con este 429 es la norma, no la excepción.
  - **Disyuntor con enfriamiento largo.** `fetchArxivQueryWithCooldown` en
    `scripts/fetch.mjs` cuenta 429 consecutivos; al tercero, abre el circuito
    y se rinde con el resto de arXiv para ese mes en vez de seguir golpeando
    la API. Antes de rendirse, espera un enfriamiento que escala (90s, 180s,
    hasta un tope de 300s) y reintenta.
  - El disyuntor se reinicia entero al empezar cada mes (hay de por medio
    minutos de bioRxiv/medRxiv/OpenAlex/Europe PMC/RSS antes de que arXiv
    vuelva a intentarse, tiempo de sobra para que se recupere).

## OpenAlex

- **Endpoint**: `https://api.openalex.org/works`
- **Límite de tasa**: sin tope duro documentado, pero exige (o recomienda muy
  encarecidamente) el parámetro `mailto=` para entrar en el "polite pool" y
  evitar throttling agresivo. Cheeking siempre lo manda
  (`OPENALEX_MAILTO`, con valor por defecto en el código).
- **Licencia de los metadatos**: el catálogo de OpenAlex es CC0. El estado de
  acceso abierto del artículo original (`open_access.oa_status`) se guarda
  aparte, por ítem.
- **Rarezas conocidas**:
  - **Retry-After de más de 10 horas.** Bajo throttle severo, OpenAlex ha
    llegado a devolver un header `Retry-After: 36366` (>10h) en un HTTP 429.
    Respetar ese valor literalmente deja el proceso de ingesta colgado en
    silencio (CPU ~0%, sin ningún error en el log, "Responding: true" en
    GitHub Actions durante horas). Por eso todo `Retry-After` recibido de
    cualquier fuente se recorta a un tope de 30s (`MAX_RETRY_AFTER_MS` en
    `scripts/fetch.mjs`) antes de esperarlo.
  - Solo cuentan como artículo real los `type` `article`/`review`
    (se descartan software, datasets, paratext, grants, peer-reviews...) y
    solo si `primary_location.source.type === 'journal'` (descarta
    autopublicaciones en Zenodo/GitHub con metadatos de citas anómalos).

## bioRxiv

- **Endpoint**: `https://api.biorxiv.org/details/biorxiv/{desde}/{hasta}/{cursor}`
  (paginado por cursor; la primera página revela `count` y `total`, el resto
  de cursores se piden en paralelo con concurrencia limitada a 25).
- **Límite de tasa**: sin límite documentado públicamente. Cheeking no le
  aplica espaciado propio, pero sí timeout de 20s y hasta 3 reintentos por
  página.
- **Licencia de los metadatos**: variable por preprint — bioRxiv reporta la
  licencia elegida por el autor (`cc_by`, `cc_by_nc`, `cc_by_nd`,
  `cc_by_nc_nd`, `cc0`, o "todos los derechos reservados"); se guarda tal
  cual, por ítem.
- **Rarezas conocidas**:
  - **Timeouts intermitentes bajo paginación intensiva.** Con meses de mucho
    volumen y varias decenas de páginas pedidas en paralelo, alguna página
    puntual puede agotar el timeout de 20s o devolver un error transitorio.
    Cada página se reintenta hasta 3 veces de forma independiente; si una
    página se pierde del todo tras los reintentos, se descarta solo esa
    página (unos pocos ítems), no el mes entero.

## medRxiv

- **Endpoint**: mismo servicio que bioRxiv, cambiando el segmento de la URL
  (`https://api.biorxiv.org/details/medrxiv/...`) — mismo formato de
  respuesta, mismo código de paginación/concurrencia.
- **Límite de tasa**: igual que bioRxiv.
- **Licencia de los metadatos**: igual que bioRxiv (por preprint).
- **Rarezas conocidas**: mismos timeouts intermitentes que bioRxiv. A
  diferencia de bioRxiv, cualquier categoría nativa de medRxiv que no esté en
  el mapeo cae por defecto en `biologia` (todo el contenido de medRxiv es
  biomédico, así que no tiene sentido descartarlo como bioRxiv sí hace con
  sus categorías fuera de alcance).

## Europe PMC

- **Endpoint**: `https://www.ebi.ac.uk/europepmc/webservices/rest/search`
- **Límite de tasa**: sin tope duro documentado. Cheeking espera 300ms entre
  categorías por cortesía, con hasta 3 reintentos y 20s de timeout por
  petición.
- **Licencia de los metadatos**: variable por artículo; se guarda
  `"Open Access"` cuando `isOpenAccess: 'Y'`, o `"Ver fuente original"` en
  caso contrario.
- **Rarezas conocidas**:
  - **Falsos positivos por coincidencia laxa de palabras clave.** Europe PMC
    es un índice biomédico: la consulta por categoría (p. ej. `fisica`)
    puede devolver un paper que solo menciona "quantum" de pasada. Para
    `informatica` esto se corrigió exigiendo frases estrictas
    (`INFORMATICA_KEYWORDS_STRICT` — "computer science", "operating system",
    etc. en vez de "computer" a secas), porque era el caso más flagrante
    (papers de imagenología o física etiquetados como informática por
    "computer"/"processor"/"quantum computing" sueltos). **El resto de
    categorías siguen usando la lista de palabras clave genérica**
    (`CATEGORY_KEYWORDS`) para categoría extra en Europe PMC, con el mismo
    riesgo — se aceptó como parte del diseño: es la fuente de menor
    confianza (nivel 3) y el criterio del proyecto es "ante la duda, con
    margen de error, mejor que sin categoría en absoluto". Ver la entrada
    correspondiente en [DECISIONES.md](./DECISIONES.md) si esto cambia.

## RSS de noticias

Cuatro feeds, todos consultados igual (`fetchRssFeed`), sin autenticación:

| Medio | URL del feed |
|---|---|
| Quanta Magazine | `https://www.quantamagazine.org/feed/` |
| Phys.org | `https://phys.org/rss-feed/` |
| ScienceDaily | `https://www.sciencedaily.com/rss/all.xml` |
| Nature News | `https://www.nature.com/nature.rss` |

- **Límite de tasa**: ninguno documentado; una sola petición por feed y mes.
- **Licencia de los metadatos**: el contenido pertenece a cada medio.
  Cheeking solo guarda título, un resumen truncado (máx. 1200 caracteres) y
  el enlace al original — nunca el cuerpo completo de la noticia. El campo
  `licencia` queda como `"Ver fuente original"`.
- **Rarezas conocidas**:
  - **Sin histórico recuperable.** Un feed RSS solo expone sus publicaciones
    más recientes (normalmente los últimos 20-50 ítems de cada medio), no un
    archivo. Esto significa que Cheeking **solo puede capturar una noticia
    si la ingesta corre mientras esa noticia sigue en el feed** — no hay
    forma de "rellenar" noticias de meses pasados reingestando, a diferencia
    de los papers (arXiv, OpenAlex... sí tienen archivo consultable por
    fecha). Es la razón por la que la interfaz avisa explícitamente de que
    las noticias no tienen histórico anterior al despliegue del sitio.
  - **Sin reintentos.** A diferencia de las demás fuentes, `fetchRssFeed` usa
    `fetchText` (un `fetch` simple, sin `AbortController` ni reintentos). Un
    fallo transitorio de red en un feed puntual pierde ese feed entero para
    ese mes — se registra el error y se sigue con los demás 3, pero no se
    reintenta. No se ha visto necesario endurecerlo porque el volumen de
    fallo observado en estos 4 feeds concretos es bajo.

---

Ver también: [ARQUITECTURA.md](./ARQUITECTURA.md) ·
[DECISIONES.md](./DECISIONES.md) · [MANTENIMIENTO.md](./MANTENIMIENTO.md) ·
[README](../README.md)
