/**
 * scripts/taxonomy.mjs — subcategorías por categoría (ver sección
 * "Subcategorías" de CLAUDE.md).
 *
 * Solo `informatica` está poblada por ahora. Para añadir matemáticas o
 * física más adelante basta con añadir su entrada a los tres mapas de abajo
 * (SUBCATEGORIES, ARXIV_SUBCATEGORY_MAP, OPENALEX_SUBCATEGORY_MAP,
 * KEYWORD_SUBCATEGORY_MAP) — scripts/fetch.mjs no necesita cambios porque
 * las funciones de asignación son genéricas por categoría.
 */

/** Subcategorías válidas por categoría (para referencia/validación). */
export const SUBCATEGORIES = {
  informatica: [
    'inteligencia-artificial',
    'aprendizaje-automatico',
    'vision-por-computador',
    'procesamiento-lenguaje-natural',
    'robotica',
    'ciberseguridad',
    'sistemas-y-redes',
    'bases-de-datos',
    'ingenieria-software',
    'algoritmos-y-complejidad',
    'interaccion-persona-ordenador',
    'graficos-y-multimedia',
  ],
};

// Nivel de confianza 1 (alto): arXiv, categoría primaria + cross-lists.
// Clave = código de categoría arXiv tal cual aparece en <category term="...">.
export const ARXIV_SUBCATEGORY_MAP = {
  informatica: {
    'cs.AI': 'inteligencia-artificial',
    'cs.MA': 'inteligencia-artificial',
    'cs.LG': 'aprendizaje-automatico',
    'cs.NE': 'aprendizaje-automatico',
    'cs.IR': 'aprendizaje-automatico',
    'cs.CV': 'vision-por-computador',
    'cs.CL': 'procesamiento-lenguaje-natural',
    'cs.RO': 'robotica',
    'cs.CR': 'ciberseguridad',
    'cs.DC': 'sistemas-y-redes',
    'cs.NI': 'sistemas-y-redes',
    'cs.OS': 'sistemas-y-redes',
    'cs.PF': 'sistemas-y-redes',
    'cs.DB': 'bases-de-datos',
    'cs.SE': 'ingenieria-software',
    'cs.DS': 'algoritmos-y-complejidad',
    'cs.CC': 'algoritmos-y-complejidad',
    'cs.DM': 'algoritmos-y-complejidad',
    'cs.LO': 'algoritmos-y-complejidad',
    'cs.HC': 'interaccion-persona-ordenador',
    'cs.GR': 'graficos-y-multimedia',
    'cs.MM': 'graficos-y-multimedia',
  },
};

// Nivel de confianza 2 (medio): OpenAlex, topics/concepts.
// Clave = display_name del concept en minúsculas.
export const OPENALEX_SUBCATEGORY_MAP = {
  informatica: {
    'artificial intelligence': 'inteligencia-artificial',
    'machine learning': 'aprendizaje-automatico',
    'deep learning': 'aprendizaje-automatico',
    'artificial neural network': 'aprendizaje-automatico',
    'computer vision': 'vision-por-computador',
    'image processing': 'vision-por-computador',
    'pattern recognition (psychology)': 'vision-por-computador',
    'natural language processing': 'procesamiento-lenguaje-natural',
    'speech recognition': 'procesamiento-lenguaje-natural',
    robot: 'robotica',
    robotics: 'robotica',
    'computer security': 'ciberseguridad',
    cryptography: 'ciberseguridad',
    'computer network': 'sistemas-y-redes',
    'distributed computing': 'sistemas-y-redes',
    'operating system': 'sistemas-y-redes',
    database: 'bases-de-datos',
    'software engineering': 'ingenieria-software',
    'theoretical computer science': 'algoritmos-y-complejidad',
    algorithm: 'algoritmos-y-complejidad',
    'human–computer interaction': 'interaccion-persona-ordenador',
    'computer graphics (images)': 'graficos-y-multimedia',
    multimedia: 'graficos-y-multimedia',
  },
};

// Nivel de confianza 3 (bajo): resto de fuentes, palabras clave conservadoras
// sobre título+resumen. Solo términos inequívocos; ante la duda, se omite.
export const KEYWORD_SUBCATEGORY_MAP = {
  informatica: {
    'inteligencia-artificial': ['artificial intelligence', 'generative ai'],
    'aprendizaje-automatico': ['machine learning', 'deep learning', 'neural network', 'large language model'],
    'vision-por-computador': ['computer vision', 'image recognition', 'object detection', 'facial recognition'],
    'procesamiento-lenguaje-natural': ['natural language processing', 'language model', 'speech recognition'],
    robotica: ['robotic', 'autonomous robot', 'autonomous vehicle'],
    ciberseguridad: ['cybersecurity', 'cyberattack', 'ransomware', 'data breach', 'encryption'],
    'sistemas-y-redes': ['distributed computing', 'cloud computing', 'computer network'],
    'bases-de-datos': ['database system', 'data warehouse'],
    'ingenieria-software': ['software engineering', 'software development'],
    'algoritmos-y-complejidad': ['computational complexity', 'quantum algorithm'],
    'interaccion-persona-ordenador': ['human-computer interaction', 'user interface design'],
    'graficos-y-multimedia': ['computer graphics', '3d rendering'],
  },
};

function normalizeArxivCode(code) {
  return code.trim();
}

/**
 * Alta confianza: mapeo directo desde categoría primaria + cross-lists de
 * arXiv. `codes` son los términos <category term="..."> tal cual (p. ej.
 * ['cs.CV', 'cs.AI']).
 */
export function subcategoriasFromArxiv(categorias, codes) {
  const result = new Set();
  for (const categoria of categorias) {
    const map = ARXIV_SUBCATEGORY_MAP[categoria];
    if (!map) continue;
    for (const rawCode of codes) {
      const sub = map[normalizeArxivCode(rawCode)];
      if (sub) result.add(sub);
    }
  }
  return [...result];
}

/**
 * Confianza media: mapeo desde topics/concepts de OpenAlex. `conceptNames`
 * son display_name tal cual los devuelve la API (se normalizan aquí).
 */
export function subcategoriasFromOpenAlex(categorias, conceptNames) {
  const result = new Set();
  const lower = conceptNames.map((n) => n.toLowerCase());
  for (const categoria of categorias) {
    const map = OPENALEX_SUBCATEGORY_MAP[categoria];
    if (!map) continue;
    for (const name of lower) {
      const sub = map[name];
      if (sub) result.add(sub);
    }
  }
  return [...result];
}

/**
 * Baja confianza: palabras clave conservadoras sobre título+resumen, solo
 * para fuentes sin taxonomía propia útil (bioRxiv, medRxiv, Europe PMC, RSS).
 */
export function subcategoriasFromKeywords(categorias, text) {
  const result = new Set();
  const t = ` ${text.toLowerCase()} `;
  for (const categoria of categorias) {
    const map = KEYWORD_SUBCATEGORY_MAP[categoria];
    if (!map) continue;
    for (const [sub, keywords] of Object.entries(map)) {
      if (keywords.some((k) => t.includes(k))) result.add(sub);
    }
  }
  return [...result];
}
