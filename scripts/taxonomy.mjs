/**
 * scripts/taxonomy.mjs — subcategorías por categoría (ver sección
 * "Subcategorías" de CLAUDE.md).
 *
 * Solo `informatica` está poblada por ahora. Para añadir matemáticas o
 * física más adelante basta con añadir su entrada a los mapas de abajo
 * (SUBCATEGORIES, ARXIV_SUBCATEGORY_MAP, ARXIV_COMPOUND_RULES,
 * OPENALEX_SUBCATEGORY_MAP, KEYWORD_SUBCATEGORY_MAP) — scripts/fetch.mjs no
 * necesita cambios porque las funciones de asignación son genéricas por
 * categoría.
 */

/** Subcategorías válidas por categoría (para referencia/validación). */
export const SUBCATEGORIES = {
  informatica: [
    'ia-y-aprendizaje-automatico',
    'vision-por-computador',
    'procesamiento-lenguaje-natural',
    'robotica',
    'ciberseguridad',
    'sistemas-y-redes',
    'hpc-y-computacion-paralela',
    'arquitectura-y-hardware',
    'senales-y-electronica',
    'bases-de-datos',
    'ingenieria-software',
    'algoritmos-y-complejidad',
    'interaccion-persona-ordenador',
    'graficos-y-multimedia',
    'computacion-cuantica',
    'informatica-y-sociedad',
  ],
};

// Nivel de confianza 1 (alto): arXiv, categoría primaria + cross-lists.
// Clave = código de categoría arXiv tal cual aparece en <category term="...">.
//
// inteligencia-artificial y aprendizaje-automatico se fusionaron en una sola
// subcategoría (ia-y-aprendizaje-automatico): en la práctica se solapan casi
// por completo y como filtros separados no aportaban distinción real.
export const ARXIV_SUBCATEGORY_MAP = {
  informatica: {
    'cs.AI': 'ia-y-aprendizaje-automatico',
    'cs.MA': 'ia-y-aprendizaje-automatico',
    'cs.LG': 'ia-y-aprendizaje-automatico',
    'cs.NE': 'ia-y-aprendizaje-automatico',
    'stat.ML': 'ia-y-aprendizaje-automatico',
    'cs.IR': 'ia-y-aprendizaje-automatico',
    'cs.CV': 'vision-por-computador',
    'cs.CL': 'procesamiento-lenguaje-natural',
    'cs.RO': 'robotica',
    'cs.CR': 'ciberseguridad',
    'cs.OS': 'sistemas-y-redes',
    'cs.NI': 'sistemas-y-redes',
    'cs.DC': 'hpc-y-computacion-paralela',
    'cs.PF': 'hpc-y-computacion-paralela',
    'cs.AR': 'arquitectura-y-hardware',
    'cs.ET': 'arquitectura-y-hardware',
    'eess.SP': 'senales-y-electronica',
    'eess.IV': 'senales-y-electronica',
    'cs.DB': 'bases-de-datos',
    'cs.SE': 'ingenieria-software',
    'cs.DS': 'algoritmos-y-complejidad',
    'cs.CC': 'algoritmos-y-complejidad',
    'cs.DM': 'algoritmos-y-complejidad',
    'cs.LO': 'algoritmos-y-complejidad',
    'cs.HC': 'interaccion-persona-ordenador',
    'cs.GR': 'graficos-y-multimedia',
    'cs.MM': 'graficos-y-multimedia',
    'cs.CY': 'informatica-y-sociedad',
    'cs.SI': 'informatica-y-sociedad',
    'cs.DL': 'informatica-y-sociedad',
  },
};

// Reglas que dependen de la combinación de códigos (no de uno solo). arXiv
// no tiene un código "cs.QC": la computación cuántica desde el lado de
// informática se publica como cs.ET (Emerging Technologies, categoría muy
// genérica) con cross-list a quant-ph. Exigir ambos evita que cualquier
// paper de "tecnología emergente" no cuántica caiga aquí.
export const ARXIV_COMPOUND_RULES = {
  informatica: [
    {
      subcategoria: 'computacion-cuantica',
      test: (codes) => codes.includes('cs.ET') && codes.some((c) => c.startsWith('quant-ph')),
    },
  ],
};

// Si la categoría primaria de un paper ya es una de estas (los subcampos con
// más volumen, con diferencia), sus cross-lists dejan de asignar subcategoría
// propia. Sin esto, un paper cuya primaria es cs.LG y cross-listea a cs.AR
// (arquitectura) se cuela en arquitectura-y-hardware sin serlo realmente, y
// esos falsos positivos desplazan a los papers de hardware genuinos en
// subcategorías de pool pequeño.
export const ARXIV_DOMINANT_PRIMARY = {
  informatica: new Set(['cs.AI', 'cs.LG', 'cs.CV', 'cs.CL']),
};

// Los cross-lists solo asignan subcategoría si la primaria del paper
// pertenece a uno de estos namespaces. Sin esto, un paper de matemáticas o
// física puro (primaria math.CA, math.OC...) que cross-listea a cs.DC o
// eess.SY se cuela en hpc-y-computacion-paralela o arquitectura-y-hardware
// sin ser realmente un paper de informática — el cross-list ahí es
// incidental (menciona la herramienta computacional, no es su aportación).
export const ARXIV_CROSSLIST_NAMESPACES = {
  informatica: [/^cs\./, /^eess\./],
};

// Nivel de confianza 2 (medio): OpenAlex, topics/concepts.
// Clave = display_name del concept en minúsculas. Los conceptos de
// computación cuántica/informática y sociedad suelen caer en level 3-4
// (específicos): el filtro de nivel se aplica en fetch.mjs, no aquí.
export const OPENALEX_SUBCATEGORY_MAP = {
  informatica: {
    'artificial intelligence': 'ia-y-aprendizaje-automatico',
    'machine learning': 'ia-y-aprendizaje-automatico',
    'deep learning': 'ia-y-aprendizaje-automatico',
    'artificial neural network': 'ia-y-aprendizaje-automatico',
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
    'quantum computer': 'computacion-cuantica',
    'quantum algorithm': 'computacion-cuantica',
    'quantum information': 'computacion-cuantica',
    'superconducting quantum computing': 'computacion-cuantica',
    'quantum error correction': 'computacion-cuantica',
    'digital library': 'informatica-y-sociedad',
    'computer ethics': 'informatica-y-sociedad',
    'social media': 'informatica-y-sociedad',
  },
};

// Nivel de confianza 3 (bajo): resto de fuentes, palabras clave conservadoras
// sobre título+resumen. Solo términos inequívocos; ante la duda, se omite.
export const KEYWORD_SUBCATEGORY_MAP = {
  informatica: {
    'ia-y-aprendizaje-automatico': [
      'artificial intelligence',
      'generative ai',
      'machine learning',
      'deep learning',
      'neural network',
      'large language model',
    ],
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
    'computacion-cuantica': ['quantum computing', 'quantum computer', 'quantum algorithm', 'quantum error correction'],
    'informatica-y-sociedad': ['digital library', 'algorithmic bias', 'internet governance', 'social media platform'],
  },
};

function normalizeArxivCode(code) {
  return code.trim();
}

/**
 * Alta confianza: mapeo desde categoría primaria + cross-lists de arXiv, con
 * dos salvedades: la primaria siempre asigna su subcategoría, pero los
 * cross-lists solo asignan la suya si (a) la primaria del paper pertenece a
 * uno de los namespaces de ARXIV_CROSSLIST_NAMESPACES para esa categoría, y
 * (b) esa primaria no está en ARXIV_DOMINANT_PRIMARY (ver comentarios ahí).
 * `codes` son los términos <category term="..."> tal cual (p. ej.
 * ['cs.CV', 'cs.AI']).
 */
export function subcategoriasFromArxiv(categorias, primaryCode, codes) {
  const result = new Set();
  const primary = primaryCode ? normalizeArxivCode(primaryCode) : null;
  for (const categoria of categorias) {
    const map = ARXIV_SUBCATEGORY_MAP[categoria];
    if (map) {
      const primarySub = primary ? map[primary] : undefined;
      if (primarySub) result.add(primarySub);

      const dominant = ARXIV_DOMINANT_PRIMARY[categoria];
      const namespaces = ARXIV_CROSSLIST_NAMESPACES[categoria];
      const primaryInNamespace = primary != null && (!namespaces || namespaces.some((re) => re.test(primary)));
      const crossListsAllowed = primaryInNamespace && !dominant?.has(primary);
      if (crossListsAllowed) {
        for (const rawCode of codes) {
          const code = normalizeArxivCode(rawCode);
          if (code === primary) continue;
          const sub = map[code];
          if (sub) result.add(sub);
        }
      }
    }
    const rules = ARXIV_COMPOUND_RULES[categoria];
    if (rules) {
      for (const rule of rules) {
        if (rule.test(codes)) result.add(rule.subcategoria);
      }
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
