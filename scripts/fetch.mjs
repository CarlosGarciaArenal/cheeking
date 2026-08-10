#!/usr/bin/env node
/**
 * scripts/fetch.mjs — script de ingesta de Cheeking.
 *
 * Consulta arXiv, OpenAlex, bioRxiv, medRxiv, Europe PMC y RSS de noticias para un mes
 * dado, normaliza todo al modelo Item, deduplica, mapea categorías nativas a
 * las 9 categorías fijas del proyecto, calcula un score de relevancia y
 * escribe:
 *   - src/data/items/YYYY-MM.json (Item[] completos del mes)
 *   - src/data/index.json (índice ligero, sin resumen/autores, de los
 *     últimos 18 meses)
 *
 * Uso:
 *   node scripts/fetch.mjs [YYYY-MM]
 *   npm run ingest -- 2026-07
 *
 * Tolerante a fallos: si una fuente falla, se registra el error y se
 * continúa con las demás. Nunca debe romper el build.
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUBCATEGORIES,
  subcategoriasFromArxiv,
  subcategoriasFromOpenAlex,
  subcategoriasFromKeywords,
} from './taxonomy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ITEMS_DIR = path.join(ROOT, 'src', 'data', 'items');
const INDEX_PATH = path.join(ROOT, 'src', 'data', 'index.json');

const CATEGORIES = [
  'informatica',
  'matematicas',
  'fisica',
  'biologia',
  'quimica',
  'astronomia',
  'ciencia-datos',
  'neurociencia',
  'ciencias-tierra',
];

const MAX_PER_CATEGORY = 150;
const MONTHS_TO_KEEP = 18;
const RESUMEN_MAX_CHARS = 1200;
const SNIPPET_MAX_CHARS = 140;
const OPENALEX_MAILTO = process.env.OPENALEX_MAILTO || 'cgarciaarenal@gmail.com';
// Tipos de OpenAlex que cuentan como "artículo" real; excluye software, datasets,
// paratext (portadas/índices de revista), grants, peer-reviews, etc.
const OPENALEX_ARTICLE_TYPES = new Set(['article', 'review']);
const USER_AGENT = 'CheekingBot/1.0 (+https://github.com/cgarciaarenal/cheeking; mailto:' + OPENALEX_MAILTO + ')';

// ---------------------------------------------------------------------------
// Utilidades de fecha
// ---------------------------------------------------------------------------

function parseMonthArg(arg) {
  const now = new Date();
  if (!arg) {
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
  }
  const m = /^(\d{4})-(\d{2})$/.exec(arg.trim());
  if (!m) {
    throw new Error(`Argumento de mes inválido: "${arg}". Formato esperado YYYY-MM.`);
  }
  return { year: Number(m[1]), month: Number(m[2]) };
}

function monthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function daysBetween(a, b) {
  return Math.abs(a.getTime() - b.getTime()) / 86_400_000;
}

function monthsAgo(year, month, n) {
  const d = new Date(Date.UTC(year, month - 1, 1));
  d.setUTCMonth(d.getUTCMonth() - n);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

// ---------------------------------------------------------------------------
// Texto: HTML entities, strip tags, normalización para dedupe
// ---------------------------------------------------------------------------

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™',
};

function decodeEntities(str) {
  if (!str) return '';
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => (name in NAMED_ENTITIES ? NAMED_ENTITIES[name] : m));
}

function stripHtml(str) {
  if (!str) return '';
  return decodeEntities(str.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function truncate(str, max = RESUMEN_MAX_CHARS) {
  if (!str) return '';
  if (str.length <= max) return str;
  const cut = str.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > 0 ? lastSpace : max - 1)}…`;
}

function stripDiacritics(str) {
  return str.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function normalizeTitleKey(title) {
  return stripDiacritics(title.toLowerCase())
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeDoi(doi) {
  if (!doi) return null;
  return doi.trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '').replace(/\/$/, '');
}

function slugId(fuente, key) {
  return `${fuente}:${stripDiacritics(key.toLowerCase()).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120)}`;
}

// ---------------------------------------------------------------------------
// Categorización por palabras clave (fallback para fuentes sin taxonomía
// propia, p. ej. RSS de noticias)
// ---------------------------------------------------------------------------

const CATEGORY_KEYWORDS = {
  informatica: ['algorithm', 'software', 'artificial intelligence', ' ai ', 'computer', 'programming', 'source code', 'cybersecurity', 'robot', 'processor', 'quantum computing', 'internet', 'encryption'],
  matematicas: ['theorem', 'proof of', 'equation', 'mathematic', 'geometry', 'algebra', 'topology', 'number theory', 'conjecture', 'prime number'],
  fisica: ['quantum', 'particle physics', 'photon', 'electron', 'magnetic field', 'relativity', 'gravity', 'black hole', 'superconduct', 'physicist', 'thermodynamic'],
  biologia: ['gene ', 'genome', 'protein', 'cell biology', ' dna', ' rna', 'species', 'evolution', 'organism', 'microbe', 'bacteria', 'virus', 'ecosystem', 'biology', 'wildlife', 'plant', 'animal'],
  quimica: ['molecule', 'chemical', 'compound', 'chemical reaction', 'catalyst', 'polymer', 'chemistry', 'enzyme', 'chemist'],
  astronomia: ['galaxy', ' star ', 'planet', 'telescope', 'astronom', 'cosmic', 'universe', 'exoplanet', 'nebula', 'asteroid', 'comet', 'nasa', 'space mission', 'black hole', 'solar system'],
  'ciencia-datos': ['machine learning', 'data science', 'neural network', 'deep learning', 'dataset', 'statistical model', 'big data', 'large language model'],
  neurociencia: ['brain', 'neuron', 'neuroscience', 'cognitive', 'neural circuit', 'synap', 'neuroscientist', 'memory formation'],
  'ciencias-tierra': ['climate', 'earthquake', 'volcano', 'ocean', 'geolog', 'atmospher', 'glacier', 'tectonic', 'weather', 'soil', 'seismic'],
};

// Palabras clave de informatica mucho más restrictivas: solo frases
// multi-palabra que casi nunca aparecen de pasada en un paper biomédico
// (a diferencia de "computer", "processor" o "quantum computing", que sí
// aparecen — p. ej. "computed tomography", "quantum sensors" en física de
// partículas). Se usan en fuentes con fuerte sesgo biomédico (Europe PMC)
// para que informatica solo se asigne ante coincidencia muy clara.
const INFORMATICA_KEYWORDS_STRICT = [
  'computer science',
  'software engineering',
  'programming language',
  'cybersecurity',
  'cyberattack',
  'ransomware',
  'operating system',
  'computer architecture',
  'distributed computing',
  'computer network',
  'database system',
  'encryption algorithm',
  'open-source software',
  'source code repository',
];

/**
 * `strictCategorias` fuerza, para esas categorías, usar
 * INFORMATICA_KEYWORDS_STRICT (u otras listas estrictas futuras) en vez de
 * CATEGORY_KEYWORDS. El resto de categorías se evalúan como siempre.
 */
function categorizeByKeywords(text, strictCategorias = new Set()) {
  const t = ` ${text.toLowerCase()} `;
  const found = new Set();
  for (const [cat, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    const activeKeywords = strictCategorias.has(cat) && cat === 'informatica' ? INFORMATICA_KEYWORDS_STRICT : keywords;
    if (activeKeywords.some((k) => t.includes(k))) found.add(cat);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Mapeo de categorías nativas por fuente
// ---------------------------------------------------------------------------

// arXiv: prefijos de categoría -> una o más de nuestras 9 categorías.
const ARXIV_CATEGORY_MAP = [
  [/^physics\.chem-ph/, ['quimica']],
  [/^physics\.geo-ph/, ['ciencias-tierra']],
  [/^physics\.ao-ph/, ['ciencias-tierra']],
  [/^physics\.bio-ph/, ['biologia']],
  [/^physics\.data-an/, ['ciencia-datos']],
  [/^physics\./, ['fisica']],
  [/^cond-mat\./, ['fisica']],
  [/^hep-(th|ph|lat|ex)/, ['fisica']],
  [/^gr-qc/, ['fisica']],
  [/^quant-ph/, ['fisica']],
  [/^nucl-(th|ex)/, ['fisica']],
  [/^math-ph/, ['fisica', 'matematicas']],
  [/^astro-ph\./, ['astronomia']],
  [/^math\./, ['matematicas']],
  [/^q-bio\.NC/, ['neurociencia']],
  [/^q-bio\./, ['biologia']],
  [/^q-fin\./, ['ciencia-datos']],
  [/^stat\./, ['ciencia-datos']],
  [/^cs\.(LG|AI|CL|NE|IR)/, ['informatica', 'ciencia-datos']],
  [/^cs\./, ['informatica']],
  [/^eess\./, ['informatica']],
];

function mapArxivCategories(codes) {
  const result = new Set();
  for (const code of codes) {
    for (const [re, cats] of ARXIV_CATEGORY_MAP) {
      if (re.test(code)) cats.forEach((c) => result.add(c));
    }
  }
  return result;
}

// Grupos de consulta arXiv por cada una de nuestras categorías.
//
// Antes usábamos comodines (cat:cs.*, cat:math.*...) en una sola petición
// con un único max_results compartido: el subcampo con más volumen (p. ej.
// cs.LG dentro de cs.*) se comía el cupo entero y los subcampos pequeños
// nunca aparecían. `perCategory` sustituye eso por una petición — y un
// max_results — por cada categoría arXiv individual. `combined` mantiene el
// comportamiento antiguo (varios códigos en una sola petición) para los
// grupos que no presentan ese problema o que no se ha pedido tocar.
//
// Los códigos de fisica excluyen physics.chem-ph/geo-ph/ao-ph/bio-ph/data-an:
// ya se consultan aparte bajo quimica/ciencias-tierra/biologia/ciencia-datos,
// y duplicarlos aquí solo gastaría peticiones sin aportar cobertura nueva.
const ARXIV_QUERY_GROUPS = {
  informatica: {
    perCategory: [
      'cs.AI', 'cs.AR', 'cs.CC', 'cs.CE', 'cs.CG', 'cs.CL', 'cs.CR', 'cs.CV', 'cs.CY', 'cs.DB',
      'cs.DC', 'cs.DL', 'cs.DM', 'cs.DS', 'cs.ET', 'cs.FL', 'cs.GL', 'cs.GR', 'cs.GT', 'cs.HC',
      'cs.IR', 'cs.IT', 'cs.LG', 'cs.LO', 'cs.MA', 'cs.MM', 'cs.MS', 'cs.NA', 'cs.NE', 'cs.NI',
      'cs.OH', 'cs.OS', 'cs.PF', 'cs.PL', 'cs.RO', 'cs.SC', 'cs.SD', 'cs.SE', 'cs.SI',
      'eess.SP', 'eess.SY', 'eess.IV',
    ],
    maxPerCategory: 120,
  },
  matematicas: {
    perCategory: [
      'math.AC', 'math.AG', 'math.AP', 'math.AT', 'math.CA', 'math.CO', 'math.CT', 'math.CV',
      'math.DG', 'math.DS', 'math.FA', 'math.GM', 'math.GN', 'math.GR', 'math.GT', 'math.HO',
      'math.IT', 'math.KT', 'math.LO', 'math.MG', 'math.MP', 'math.NA', 'math.NT', 'math.OA',
      'math.OC', 'math.PR', 'math.QA', 'math.RA', 'math.RT', 'math.SG', 'math.SP', 'math.ST',
    ],
    maxPerCategory: 120,
  },
  fisica: {
    perCategory: [
      'physics.acc-ph', 'physics.app-ph', 'physics.atm-clus', 'physics.atom-ph', 'physics.class-ph',
      'physics.comp-ph', 'physics.ed-ph', 'physics.flu-dyn', 'physics.gen-ph', 'physics.hist-ph',
      'physics.ins-det', 'physics.med-ph', 'physics.optics', 'physics.plasm-ph', 'physics.pop-ph',
      'physics.soc-ph', 'physics.space-ph',
    ],
    maxPerCategory: 120,
    combined: ['cond-mat.*', 'hep-th', 'hep-ph', 'hep-lat', 'hep-ex', 'gr-qc', 'quant-ph', 'nucl-th', 'nucl-ex', 'math-ph'],
    maxCombined: 250,
  },
  biologia: {
    perCategory: ['q-bio.BM', 'q-bio.CB', 'q-bio.GN', 'q-bio.MN', 'q-bio.NC', 'q-bio.OT', 'q-bio.PE', 'q-bio.QM', 'q-bio.SC', 'q-bio.TO'],
    maxPerCategory: 120,
  },
  quimica: { combined: ['physics.chem-ph'], maxCombined: 250 },
  astronomia: { combined: ['astro-ph.*'], maxCombined: 250 },
  'ciencia-datos': { combined: ['stat.*', 'cs.LG', 'cs.AI'], maxCombined: 250 },
  neurociencia: { combined: ['q-bio.NC'], maxCombined: 250 },
  'ciencias-tierra': { combined: ['physics.geo-ph', 'physics.ao-ph'], maxCombined: 250 },
};

// bioRxiv: categoría propia -> una o más de nuestras 9 categorías.
const BIORXIV_CATEGORY_MAP = {
  neuroscience: ['neurociencia'],
  bioinformatics: ['biologia', 'ciencia-datos'],
  genomics: ['biologia'],
  genetics: ['biologia'],
  microbiology: ['biologia'],
  immunology: ['biologia'],
  biochemistry: ['quimica', 'biologia'],
  biophysics: ['fisica', 'biologia'],
  ecology: ['biologia'],
  'evolutionary biology': ['biologia'],
  'cell biology': ['biologia'],
  'developmental biology': ['biologia'],
  'plant biology': ['biologia'],
  'systems biology': ['biologia', 'ciencia-datos'],
  'synthetic biology': ['biologia'],
  'molecular biology': ['biologia'],
  'pharmacology and toxicology': ['biologia', 'quimica'],
  'cancer biology': ['biologia'],
  epidemiology: ['biologia'],
  zoology: ['biologia'],
  physiology: ['biologia'],
  'animal behavior and cognition': ['biologia', 'neurociencia'],
  'stem cell research': ['biologia'],
  paleontology: ['biologia', 'ciencias-tierra'],
  genetics_genomics: ['biologia'],
};

// medRxiv: categoría propia -> una o más de nuestras 9 categorías. A
// diferencia de bioRxiv, cualquier categoría no listada cae por defecto en
// "biologia" (todo el contenido de medRxiv es biomédico).
const MEDRXIV_CATEGORY_MAP = {
  'addiction medicine': ['biologia', 'neurociencia'],
  allergy: ['biologia'],
  anesthesia: ['biologia'],
  'cardiovascular medicine': ['biologia'],
  dentistry: ['biologia'],
  'dentistry and oral medicine': ['biologia'],
  dermatology: ['biologia'],
  'emergency medicine': ['biologia'],
  endocrinology: ['biologia'],
  'endocrinology (including diabetes mellitus and metabolic disease)': ['biologia'],
  epidemiology: ['biologia', 'ciencia-datos'],
  'forensic medicine': ['biologia'],
  gastroenterology: ['biologia'],
  'genetic and genomic medicine': ['biologia'],
  'geriatric medicine': ['biologia'],
  'health economics': ['ciencia-datos', 'biologia'],
  'health informatics': ['informatica', 'ciencia-datos'],
  'health policy': ['biologia'],
  hematology: ['biologia'],
  'hiv/aids': ['biologia'],
  'infectious diseases': ['biologia'],
  'infectious diseases (except hiv/aids)': ['biologia'],
  'intensive care and critical care medicine': ['biologia'],
  'medical education': ['biologia'],
  'medical ethics': ['biologia'],
  nephrology: ['biologia'],
  neurology: ['neurociencia'],
  nursing: ['biologia'],
  nutrition: ['biologia'],
  'obstetrics and gynecology': ['biologia'],
  'occupational and environmental health': ['biologia', 'ciencias-tierra'],
  oncology: ['biologia'],
  ophthalmology: ['biologia'],
  orthopedics: ['biologia'],
  otolaryngology: ['biologia'],
  'pain medicine': ['biologia', 'neurociencia'],
  'palliative medicine': ['biologia'],
  pathology: ['biologia'],
  pediatrics: ['biologia'],
  'primary care research': ['biologia'],
  'psychiatry and clinical psychology': ['neurociencia', 'biologia'],
  'public and global health': ['biologia'],
  'radiology and imaging': ['biologia', 'ciencia-datos'],
  'rehabilitation medicine and physical therapy': ['biologia'],
  'respiratory medicine': ['biologia'],
  rheumatology: ['biologia'],
  'sexual and reproductive health': ['biologia'],
  'sports medicine': ['biologia'],
  surgery: ['biologia'],
  toxicology: ['biologia', 'quimica'],
  urology: ['biologia'],
};

// Términos de búsqueda para OpenAlex / Europe PMC por cada categoría propia.
const SEARCH_TERMS = {
  informatica: 'computer science',
  matematicas: 'mathematics',
  fisica: 'physics',
  biologia: 'biology',
  quimica: 'chemistry',
  astronomia: '(astronomy OR astrophysics)',
  'ciencia-datos': '(data science OR machine learning)',
  neurociencia: 'neuroscience',
  'ciencias-tierra': '(geology OR climate science OR earth science)',
};

// Categorías/etiquetas nativas de RSS de noticias -> nuestras categorías.
const NEWS_CATEGORY_MAP = {
  physics: ['fisica'],
  'quantum physics': ['fisica'],
  biology: ['biologia'],
  chemistry: ['quimica'],
  astronomy: ['astronomia'],
  'astronomy & astrophysics': ['astronomia'],
  'space exploration': ['astronomia'],
  space: ['astronomia'],
  mathematics: ['matematicas'],
  'computer sciences': ['informatica'],
  'computer science': ['informatica'],
  technology: ['informatica'],
  neuroscience: ['neurociencia'],
  'earth sciences': ['ciencias-tierra'],
  'earth science': ['ciencias-tierra'],
  environment: ['ciencias-tierra'],
  ecology: ['biologia'],
  'paleontology & fossils': ['biologia'],
  agriculture: ['biologia'],
  'data science': ['ciencia-datos'],
};

// ---------------------------------------------------------------------------
// Prestigio de fuente (0-1) y pesos del score
// ---------------------------------------------------------------------------

const SOURCE_PRESTIGE = {
  arXiv: 0.55,
  OpenAlex: 0.7,
  bioRxiv: 0.5,
  medRxiv: 0.5,
  'Europe PMC': 0.75,
  'Quanta Magazine': 0.85,
  'Phys.org': 0.55,
  ScienceDaily: 0.5,
  'Nature News': 0.95,
};

// Con el peso de citas original (0.4), bioRxiv/medRxiv (preprints sin citas
// por definición: acaban de publicarse) nunca superaban ~28 puntos frente a
// los ~45-50 de arXiv/OpenAlex, así que quedaban invisibles en el cap por
// categoría pese a tener miles de candidatos. Se baja el peso de citas y se
// sube prestigio+recencia para que un preprint reciente de fuente razonable
// pueda competir de verdad, sin dejar de premiar el contenido ya citado.
const SCORE_WEIGHTS = { citas: 0.25, prestigio: 0.3, crossList: 0.2, recencia: 0.25 };

function clamp01(x) {
  return Math.max(0, Math.min(1, x));
}

function computeScore({ fuente, fecha, citations = null, crossListCount = null, refDate }) {
  const recencyDays = clamp01(1 - daysBetween(new Date(fecha), refDate) / 30);
  const citationScore = citations == null ? 0 : clamp01(Math.log10(1 + citations) / Math.log10(1 + 500));
  const crossListScore = crossListCount == null ? 0 : clamp01((crossListCount - 1) / 5);
  const prestige = SOURCE_PRESTIGE[fuente] ?? 0.5;
  const raw =
    SCORE_WEIGHTS.citas * citationScore +
    SCORE_WEIGHTS.prestigio * prestige +
    SCORE_WEIGHTS.crossList * crossListScore +
    SCORE_WEIGHTS.recencia * recencyDays;
  return Math.round(clamp01(raw) * 100);
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, ...options });
  if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
  return res.json();
}

async function fetchText(url, options = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, ...options });
  if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
  return res.text();
}

/**
 * fetch con timeout explícito por petición y reintentos con backoff
 * exponencial. Usado por las fuentes propensas a timeouts/HTTP 429
 * intermitentes bajo paginación intensiva (arXiv, bioRxiv, medRxiv), para
 * que un fallo puntual no tire toda la consulta.
 */
// Tope duro para Retry-After: un servidor bajo throttle severo puede pedir
// horas de espera (OpenAlex ha llegado a pedir Retry-After: 36366, >10h) —
// sin este tope, sleep(retryAfterMs) deja el proceso de ingesta colgado
// horas sin ningún error visible (CPU ~0%, "Responding: true", nada en el
// log). Por encima del tope simplemente fallamos rápido y el llamador decide
// (reintentar más tarde, seguir con otra fuente, etc.), en vez de bloquear
// toda la ingesta del mes.
const MAX_RETRY_AFTER_MS = 30_000;

async function fetchWithRetry(url, { as = 'text', maxAttempts = 3, timeoutMs = 20_000, baseDelayMs = 1000 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, ...(as === 'json' ? { Accept: 'application/json' } : {}) },
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} en ${url}`);
        err.status = res.status;
        const retryAfterHeader = res.headers.get('retry-after');
        err.retryAfterMs = retryAfterHeader ? Math.min(Number(retryAfterHeader) * 1000, MAX_RETRY_AFTER_MS) : null;
        throw err;
      }
      return as === 'json' ? await res.json() : await res.text();
    } catch (err) {
      lastErr = err.name === 'AbortError' ? new Error(`timeout tras ${timeoutMs}ms en ${url}`) : err;
      if (attempt < maxAttempts) {
        // Si el servidor indica Retry-After (típico en 429), lo respetamos
        // (con tope) en vez del backoff exponencial por defecto.
        const delay = lastErr.retryAfterMs ?? baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
        await sleep(delay);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`${url} falló tras ${maxAttempts} intentos: ${lastErr.message}`);
}

async function fetchTextRetry(url, opts) {
  return fetchWithRetry(url, { ...opts, as: 'text' });
}

async function fetchJsonRetry(url, opts) {
  return fetchWithRetry(url, { ...opts, as: 'json' });
}

/** Envuelve la ingesta de una fuente para que nunca rompa el resto del script. */
async function runSource(nombre, stats, fn) {
  const entry = { fuente: nombre, ok: true, crudos: 0, normalizados: 0, error: null };
  stats.push(entry);
  try {
    const items = await fn();
    entry.crudos = items.length;
    entry.normalizados = items.filter(Boolean).length;
    return items.filter(Boolean);
  } catch (err) {
    entry.ok = false;
    entry.error = err instanceof Error ? err.message : String(err);
    console.error(`  ✗ ${nombre}: ${entry.error}`);
    return [];
  }
}

// ---------------------------------------------------------------------------
// XML/RSS ligero (sin dependencias)
// ---------------------------------------------------------------------------

function extractTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  if (!m) return '';
  return m[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim();
}

function extractAllTags(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(block))) {
    out.push(m[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim());
  }
  return out;
}

function parseRssItems(xml) {
  const blocks = extractAllTags(xml, 'item');
  return blocks.map((block) => {
    const title = decodeEntities(stripHtml(extractTag(block, 'title')));
    const link = decodeEntities(extractTag(block, 'link')).trim();
    const description = extractTag(block, 'description') || extractTag(block, 'content:encoded');
    const pubDateRaw = extractTag(block, 'pubDate') || extractTag(block, 'dc:date');
    const categories = extractAllTags(block, 'category').map((c) => decodeEntities(c).trim());
    return { title, link, description, pubDateRaw, categories };
  });
}

// ---------------------------------------------------------------------------
// arXiv
// ---------------------------------------------------------------------------

const ARXIV_BASE = 'http://export.arxiv.org/api/query';
const ARXIV_SPACING_MS = 3100;
let lastArxivRequest = 0;

// Un backoff corto (segundos) no sirve contra el 429 sostenido que devuelve
// arXiv tras una ráfaga de decenas de peticiones seguidas — reintentar
// rápido varias veces solo añade más peticiones durante la ventana de
// bloqueo y probablemente la alarga. arxivRequest hace UN intento (sin
// reintentos internos); quien la llama decide si vale la pena esperar un
// enfriamiento largo y reintentar, o simplemente registrar el fallo y seguir
// con la siguiente categoría (ver fetchArxivForCategory).
async function arxivRequest(params) {
  const waitMs = ARXIV_SPACING_MS - (Date.now() - lastArxivRequest);
  if (waitMs > 0) await sleep(waitMs);
  lastArxivRequest = Date.now();
  const url = `${ARXIV_BASE}?${params.toString()}`;
  return fetchTextRetry(url, { maxAttempts: 1, timeoutMs: 20_000 });
}

function parseArxivEntries(xml) {
  const blocks = extractAllTags(xml, 'entry');
  return blocks.map((block) => {
    const id = extractTag(block, 'id');
    const arxivId = (id.match(/abs\/([^v]+)/) || [])[1] || id;
    const title = decodeEntities(stripHtml(extractTag(block, 'title'))).replace(/\s+/g, ' ');
    const summary = decodeEntities(stripHtml(extractTag(block, 'summary')));
    const published = extractTag(block, 'published');
    const authors = extractAllTags(block, 'author').map((a) => decodeEntities(stripHtml(extractTag(a, 'name'))));
    const categoryTags = [...block.matchAll(/<category term="([^"]+)"/g)].map((m) => m[1]);
    const primaryMatch = /<arxiv:primary_category[^>]*\sterm="([^"]+)"/.exec(block);
    const primaryCategory = primaryMatch ? primaryMatch[1] : categoryTags[0] ?? null;
    const doiMatch = /<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/.exec(block);
    const doi = doiMatch ? decodeEntities(doiMatch[1]).trim() : null;
    return { arxivId, title, summary, published, authors, categoryTags, primaryCategory, doi, url: `https://arxiv.org/abs/${arxivId}` };
  });
}

async function fetchArxivQuery(catQuery, maxResults, from, to) {
  const params = new URLSearchParams();
  params.set('search_query', `${catQuery} AND submittedDate:[${from} TO ${to}]`);
  params.set('sortBy', 'submittedDate');
  params.set('sortOrder', 'descending');
  params.set('max_results', String(maxResults));
  const xml = await arxivRequest(params);
  return parseArxivEntries(xml);
}

// Consultar por categoría individual (en vez de comodín) multiplica el
// número de peticiones por mes. En la práctica, arXiv responde con 429
// sostenido tras varias decenas de peticiones seguidas — un backoff corto no
// lo resuelve (solo genera más peticiones durante la ventana de bloqueo, que
// probablemente la alarga). fetchArxivQueryWithCooldown implementa un
// disyuntor: en un 429, espera un enfriamiento largo (que escala si se repite)
// y reintenta una vez; si tras varias rachas seguimos bloqueados, se rinde
// para el resto del mes en vez de seguir golpeando la API sin resultado.
const ARXIV_BASE_COOLDOWN_MS = 90_000;
const ARXIV_MAX_COOLDOWN_MS = 300_000;
const ARXIV_CIRCUIT_BREAKER_THRESHOLD = 3;
let arxivConsecutive429 = 0;
let arxivCircuitOpen = false;

async function fetchArxivQueryWithCooldown(catQuery, maxResults, from, to, label) {
  if (arxivCircuitOpen) throw new Error('circuito abierto (429 sostenido): se omite');
  try {
    const entries = await fetchArxivQuery(catQuery, maxResults, from, to);
    arxivConsecutive429 = 0;
    return entries;
  } catch (err) {
    if (err.status !== 429) throw err;
    arxivConsecutive429++;
    if (arxivConsecutive429 > ARXIV_CIRCUIT_BREAKER_THRESHOLD) {
      arxivCircuitOpen = true;
      throw new Error(`sigue en 429 tras ${arxivConsecutive429} rachas con enfriamiento; se omite el resto de arXiv este mes`);
    }
    const cooldown = Math.min(ARXIV_BASE_COOLDOWN_MS * 2 ** (arxivConsecutive429 - 1), ARXIV_MAX_COOLDOWN_MS);
    console.error(`    ⏸ arXiv ${label}: HTTP 429 (racha ${arxivConsecutive429}/${ARXIV_CIRCUIT_BREAKER_THRESHOLD}), enfriando ${Math.round(cooldown / 1000)}s…`);
    await sleep(cooldown);
    const entries = await fetchArxivQuery(catQuery, maxResults, from, to);
    arxivConsecutive429 = 0;
    return entries;
  }
}

async function fetchArxivForCategory(categoria, year, month) {
  const last = lastDayOfMonth(year, month);
  const from = `${year}${String(month).padStart(2, '0')}010000`;
  const to = `${year}${String(month).padStart(2, '0')}${String(last).padStart(2, '0')}2359`;
  const group = ARXIV_QUERY_GROUPS[categoria];
  const entries = [];

  if (group.perCategory) {
    for (let i = 0; i < group.perCategory.length; i++) {
      if (arxivCircuitOpen) break;
      const code = group.perCategory[i];
      // Cada código es su propia petición: un fallo puntual en uno no debe
      // perder los otros ~40 (misma lógica que ya aplicamos a nivel de
      // categoría propia — aquí hace falta también, porque ahora una sola
      // "categoría" son decenas de peticiones independientes).
      try {
        const found = await fetchArxivQueryWithCooldown(`cat:${code}`, group.maxPerCategory, from, to, `[${categoria}] ${code}`);
        entries.push(...found);
        console.log(`    arXiv [${categoria}] ${code} (${i + 1}/${group.perCategory.length}): ${found.length} ítems`);
      } catch (err) {
        console.error(`    ✗ arXiv [${categoria}] ${code}: ${err.message}`);
      }
    }
  }

  if (group.combined && !arxivCircuitOpen) {
    const catQuery = group.combined.length > 1 ? `(${group.combined.map((c) => `cat:${c}`).join(' OR ')})` : `cat:${group.combined[0]}`;
    try {
      const found = await fetchArxivQueryWithCooldown(catQuery, group.maxCombined ?? 250, from, to, `[${categoria}] combined`);
      entries.push(...found);
    } catch (err) {
      console.error(`    ✗ arXiv [${categoria}] combined: ${err.message}`);
    }
  }

  return entries;
}

async function fetchArxiv(year, month, refDate) {
  // Cada mes empieza con el disyuntor cerrado: de por medio hay minutos de
  // bioRxiv/medRxiv/OpenAlex/Europe PMC/RSS, tiempo de sobra para que arXiv
  // se recupere de un bloqueo del mes anterior.
  arxivConsecutive429 = 0;
  arxivCircuitOpen = false;

  const seen = new Map();
  for (const categoria of CATEGORIES) {
    if (arxivCircuitOpen) {
      console.error(`  ✗ arXiv [${categoria}]: omitida, disyuntor abierto por 429 sostenido`);
      continue;
    }
    let entries;
    try {
      entries = await fetchArxivForCategory(categoria, year, month);
    } catch (err) {
      // Un fallo en una categoría no debe tirar las 8 restantes: se registra
      // y se sigue, igual que en OpenAlex/Europe PMC.
      console.error(`  ✗ arXiv [${categoria}]: ${err.message}`);
      continue;
    }
    for (const e of entries) {
      if (seen.has(e.arxivId)) continue;
      const categorias = [...mapArxivCategories(e.categoryTags)];
      if (categorias.length === 0) continue;
      const item = {
        id: slugId('arxiv', e.arxivId),
        tipo: 'paper',
        titulo: e.title,
        resumen: truncate(e.summary),
        autores: e.authors,
        categorias,
        subcategorias: subcategoriasFromArxiv(categorias, e.primaryCategory, e.categoryTags),
        fecha: e.published,
        fuente: 'arXiv',
        url: e.url,
        doi: e.doi ? normalizeDoi(e.doi) : undefined,
        licencia: 'arXiv.org (acceso abierto)',
        score: computeScore({ fuente: 'arXiv', fecha: e.published, crossListCount: e.categoryTags.length, refDate }),
      };
      seen.set(e.arxivId, item);
    }
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------------------
// OpenAlex
// ---------------------------------------------------------------------------

function reconstructAbstract(invertedIndex) {
  if (!invertedIndex) return '';
  const positions = [];
  for (const [word, idxs] of Object.entries(invertedIndex)) {
    for (const i of idxs) positions[i] = word;
  }
  return positions.join(' ').replace(/\s+/g, ' ').trim();
}

async function fetchOpenAlexForCategory(categoria, year, month) {
  const last = lastDayOfMonth(year, month);
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const to = `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  const url = new URL('https://api.openalex.org/works');
  // title_and_abstract.search (en vez del parámetro `search`, que es de
  // texto completo) evita falsos positivos de papers que solo mencionan el
  // término de pasada en el cuerpo o las referencias.
  url.searchParams.set(
    'filter',
    `title_and_abstract.search:${SEARCH_TERMS[categoria]},from_publication_date:${from},to_publication_date:${to}`
  );
  url.searchParams.set('sort', 'cited_by_count:desc');
  url.searchParams.set('per-page', String(MAX_PER_CATEGORY));
  url.searchParams.set('mailto', OPENALEX_MAILTO);
  url.searchParams.set(
    'select',
    'id,doi,title,type,publication_date,authorships,cited_by_count,concepts,abstract_inverted_index,primary_location,open_access'
  );
  const data = await fetchJsonRetry(url.toString(), { maxAttempts: 3, timeoutMs: 20_000, baseDelayMs: 1500 });
  return data.results || [];
}

async function fetchOpenAlex(year, month, refDate) {
  const seen = new Map();
  let failedCategories = 0;
  let lastError = null;
  for (const categoria of CATEGORIES) {
    let results = [];
    try {
      results = await fetchOpenAlexForCategory(categoria, year, month);
    } catch (err) {
      console.error(`  ✗ OpenAlex [${categoria}]: ${err.message}`);
      failedCategories++;
      lastError = err;
      continue;
    }
    await sleep(1000);
    for (const w of results) {
      if (!OPENALEX_ARTICLE_TYPES.has(w.type)) continue;
      // Exigir que la ubicación primaria sea una revista real descarta
      // depósitos de autopublicación en repositorios genéricos (Zenodo,
      // GitHub, etc.) que a veces traen metadatos de citas anómalos.
      if (w.primary_location?.source?.type !== 'journal') continue;
      const doi = w.doi ? normalizeDoi(w.doi) : null;
      const key = doi || w.id;
      // Para subcategorías, un filtro más permisivo que el de categorías:
      // conceptos específicos (p. ej. "Quantum computer", "Digital library")
      // suelen caer en level 3-4, y aquí un falso positivo pesa menos que a
      // nivel de categoría (confianza media, explícitamente asumida en
      // CLAUDE.md). Se compensa el nivel más permisivo con un score algo
      // más exigente.
      const subcatConceptNames = (w.concepts || [])
        .filter((c) => c.level <= 4 && c.score >= 0.5)
        .map((c) => c.display_name);
      if (seen.has(key)) {
        const existing = seen.get(key);
        existing.categorias = [...new Set([...existing.categorias, categoria])];
        existing.subcategorias = [
          ...new Set([...existing.subcategorias, ...subcategoriasFromOpenAlex(existing.categorias, subcatConceptNames)]),
        ];
        continue;
      }
      const abstract = truncate(reconstructAbstract(w.abstract_inverted_index));
      if (!abstract) continue; // sin resumen abierto disponible: descartar
      // Los concepts de OpenAlex son ruidosos: solo usamos los de campo
      // amplio (level <= 1) y con confianza razonable (score >= 0.5) para no
      // asignar categorías espurias (p. ej. "Physics" con score 0).
      const conceptNames = (w.concepts || [])
        .filter((c) => c.level <= 1 && c.score >= 0.5)
        .map((c) => c.display_name)
        .join(' ');
      const extraCats = categorizeByKeywords(`${w.title} ${conceptNames}`);
      const categorias = [...new Set([categoria, ...extraCats])];
      const licencia = w.open_access?.oa_status
        ? `Open Access (${w.open_access.oa_status})`
        : w.primary_location?.license || 'Ver fuente original';
      const item = {
        id: slugId('openalex', key),
        tipo: 'paper',
        titulo: decodeEntities(w.title || 'Sin título'),
        resumen: abstract,
        autores: (w.authorships || []).map((a) => a.author?.display_name).filter(Boolean),
        categorias,
        subcategorias: subcategoriasFromOpenAlex(categorias, subcatConceptNames),
        fecha: w.publication_date,
        fuente: 'OpenAlex',
        url: w.primary_location?.landing_page_url || w.id,
        doi: doi || undefined,
        licencia,
        score: computeScore({ fuente: 'OpenAlex', fecha: w.publication_date, citations: w.cited_by_count, refDate }),
      };
      seen.set(key, item);
    }
  }
  if (failedCategories === CATEGORIES.length) {
    // Todas las categorías fallaron: esto es un fallo de la fuente, no un
    // éxito con cero resultados. Si no se lanza aquí, runSource lo marca
    // ok:true con 0 ítems y el chequeo de cordura en CI nunca se entera de
    // que OpenAlex realmente cayó (mismo problema que ya se corrigió para
    // el disyuntor de arXiv).
    throw new Error(`las ${CATEGORIES.length} categorías fallaron; última: ${lastError?.message}`);
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------------------
// bioRxiv / medRxiv (mismo endpoint, mismo formato de respuesta)
// ---------------------------------------------------------------------------

// Tope de seguridad para no entrar en bucle infinito si la API devolviera un
// `total` inconsistente. En la práctica ningún mes real se acerca a esto
// (300 páginas ya cubrían de sobra un mes completo de bioRxiv); esto solo
// evita un fetch descontrolado, no limita la cobertura real.
const RXIV_MAX_PAGES = 3000;

const RXIV_LICENSE_MAP = {
  cc_by: 'CC BY',
  cc_by_nc: 'CC BY-NC',
  cc_by_nd: 'CC BY-ND',
  cc_by_nc_nd: 'CC BY-NC-ND',
  cc0: 'CC0',
  cc_no: 'Todos los derechos reservados',
};

const RXIV_CONCURRENCY = 25;

/**
 * Pagina por cursor hasta agotar el `total` reportado por la API (o el tope
 * de seguridad). La primera página revela `count` (tamaño de página) y
 * `total`, con lo que el resto de cursores son predecibles de antemano: se
 * piden en paralelo (con límite de concurrencia) en vez de uno a uno, porque
 * la API de bioRxiv/medRxiv puede tardar varios segundos por petición y no
 * publica un límite de tasa que desaconseje la concurrencia moderada.
 */
async function fetchRxivCollection(server, from, to) {
  const baseUrl = `https://api.biorxiv.org/details/${server}/${from}/${to}`;
  const first = await fetchJsonRetry(`${baseUrl}/0`, { maxAttempts: 3, timeoutMs: 20_000 });
  const results = [...(first.collection || [])];
  const count = first.messages?.[0]?.count ?? results.length;
  const total = Number(first.messages?.[0]?.total ?? 0);
  if (count === 0 || count >= total) return results;

  const cursors = [];
  for (let cursor = count; cursor < total && cursors.length < RXIV_MAX_PAGES; cursor += count) {
    cursors.push(cursor);
  }
  const totalBatches = Math.ceil(cursors.length / RXIV_CONCURRENCY);

  for (let i = 0; i < cursors.length; i += RXIV_CONCURRENCY) {
    const batch = cursors.slice(i, i + RXIV_CONCURRENCY);
    const pages = await Promise.all(
      batch.map((cursor) =>
        fetchJsonRetry(`${baseUrl}/${cursor}`, { maxAttempts: 3, timeoutMs: 20_000 }).catch((err) => {
          console.error(`  ✗ ${server} cursor=${cursor}: ${err.message}`);
          return null;
        })
      )
    );
    for (const data of pages) {
      if (data?.collection) results.push(...data.collection);
    }
    console.log(`    ${server}: lote ${i / RXIV_CONCURRENCY + 1}/${totalBatches} (${results.length}/${total} ítems)`);
  }
  return results;
}

async function fetchRxivFamily(server, fuente, categoryMap, defaultCategorias, year, month, refDate) {
  const last = lastDayOfMonth(year, month);
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const to = `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  const results = await fetchRxivCollection(server, from, to);

  const seen = new Map();
  for (const p of results) {
    const doi = p.doi ? normalizeDoi(p.doi) : null;
    const key = doi || `${p.title}-${p.date}`;
    if (seen.has(key)) continue;
    const mapped = categoryMap[p.category?.toLowerCase()] || [];
    const extra = [...categorizeByKeywords(`${p.title} ${p.abstract}`)];
    const categorias = [...new Set([...(mapped.length ? mapped : defaultCategorias(extra)), ...extra])];
    if (categorias.length === 0) continue;
    seen.set(key, {
      id: slugId(fuente.toLowerCase(), key),
      tipo: 'paper',
      titulo: decodeEntities(p.title),
      resumen: truncate(decodeEntities(p.abstract || '')),
      autores: (p.authors || '').split(';').map((a) => a.trim()).filter(Boolean),
      categorias,
      subcategorias: subcategoriasFromKeywords(categorias, `${p.title} ${p.abstract || ''}`),
      fecha: p.date,
      fuente,
      url: `https://doi.org/${p.doi}`,
      doi: doi || undefined,
      licencia: RXIV_LICENSE_MAP[p.license] || p.license || 'Ver fuente original',
      score: computeScore({ fuente, fecha: p.date, refDate }),
    });
  }
  return [...seen.values()];
}

async function fetchBioRxiv(year, month, refDate) {
  return fetchRxivFamily(
    'biorxiv',
    'bioRxiv',
    BIORXIV_CATEGORY_MAP,
    (extra) => extra, // categoría bioRxiv sin mapear y sin match por palabras clave: se descarta (fuera de alcance)
    year,
    month,
    refDate
  );
}

async function fetchMedRxiv(year, month, refDate) {
  return fetchRxivFamily(
    'medrxiv',
    'medRxiv',
    MEDRXIV_CATEGORY_MAP,
    () => ['biologia'], // medRxiv es 100% biomédico: categoría sin mapear -> biologia por defecto
    year,
    month,
    refDate
  );
}

// ---------------------------------------------------------------------------
// Europe PMC
// ---------------------------------------------------------------------------

async function fetchEuropePmcForCategory(categoria, year, month) {
  const last = lastDayOfMonth(year, month);
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const to = `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  // Restringido a TITLE/ABSTRACT (no texto completo) para evitar falsos
  // positivos por menciones de pasada en el cuerpo del artículo.
  const query = `(TITLE:${SEARCH_TERMS[categoria]} OR ABSTRACT:${SEARCH_TERMS[categoria]}) AND FIRST_PDATE:[${from} TO ${to}] AND HAS_ABSTRACT:Y`;
  const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
  url.searchParams.set('query', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('pageSize', '100');
  url.searchParams.set('resultType', 'core');
  url.searchParams.set('sort', 'CITED desc');
  const data = await fetchJsonRetry(url.toString(), { maxAttempts: 3, timeoutMs: 20_000 });
  return data.resultList?.result || [];
}

async function fetchEuropePmc(year, month, refDate) {
  const seen = new Map();
  let failedCategories = 0;
  let lastError = null;
  for (const categoria of CATEGORIES) {
    let results = [];
    try {
      results = await fetchEuropePmcForCategory(categoria, year, month);
    } catch (err) {
      console.error(`  ✗ Europe PMC [${categoria}]: ${err.message}`);
      failedCategories++;
      lastError = err;
      continue;
    }
    await sleep(300);
    for (const r of results) {
      if (!r.abstractText) continue;
      const doi = r.doi ? normalizeDoi(r.doi) : null;
      const key = doi || r.id;
      if (seen.has(key)) {
        seen.get(key).categorias = [...new Set([...seen.get(key).categorias, categoria])];
        continue;
      }
      const fecha = r.firstPublicationDate || r.electronicPublicationDate || `${r.pubYear}-01-01`;
      // Europe PMC es un índice biomédico: "computer", "processor" o incluso
      // "quantum computing" aparecen de pasada en papers de física o
      // imagenología que nada tienen que ver con informática. Se exige
      // coincidencia estricta para esa categoría (ver INFORMATICA_KEYWORDS_STRICT).
      const extraCats = categorizeByKeywords(`${r.title} ${r.abstractText}`, new Set(['informatica']));
      const categorias = [...new Set([categoria, ...extraCats])];
      const autores = (r.authorList?.author || []).map((a) => a.fullName).filter(Boolean);
      const item = {
        id: slugId('europepmc', key),
        tipo: 'paper',
        titulo: decodeEntities(stripHtml(r.title || 'Sin título')),
        resumen: truncate(decodeEntities(stripHtml(r.abstractText))),
        autores,
        categorias,
        subcategorias: subcategoriasFromKeywords(categorias, `${r.title} ${r.abstractText}`),
        fecha,
        fuente: 'Europe PMC',
        url: doi ? `https://doi.org/${doi}` : `https://europepmc.org/article/${r.source}/${r.id}`,
        doi: doi || undefined,
        licencia: r.isOpenAccess === 'Y' ? 'Open Access' : 'Ver fuente original',
        score: computeScore({ fuente: 'Europe PMC', fecha, citations: r.citedByCount, refDate }),
      };
      seen.set(key, item);
    }
  }
  if (failedCategories === CATEGORIES.length) {
    throw new Error(`las ${CATEGORIES.length} categorías fallaron; última: ${lastError?.message}`);
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------------------
// RSS de noticias
// ---------------------------------------------------------------------------

const RSS_FEEDS = [
  { fuente: 'Quanta Magazine', url: 'https://www.quantamagazine.org/feed/' },
  { fuente: 'Phys.org', url: 'https://phys.org/rss-feed/' },
  { fuente: 'ScienceDaily', url: 'https://www.sciencedaily.com/rss/all.xml' },
  { fuente: 'Nature News', url: 'https://www.nature.com/nature.rss' },
];

function parseRssDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) return d;
  // dc:date suele venir como YYYY-MM-DD
  const iso = /^\d{4}-\d{2}-\d{2}/.exec(raw);
  return iso ? new Date(raw) : null;
}

async function fetchRssFeed(fuente, url, year, month, refDate) {
  const xml = await fetchText(url);
  const entries = parseRssItems(xml);
  const out = [];
  for (const e of entries) {
    const fecha = parseRssDate(e.pubDateRaw);
    if (!fecha) continue;
    if (fecha.getUTCFullYear() !== year || fecha.getUTCMonth() + 1 !== month) continue;
    if (!e.title || !e.link) continue;
    const description = truncate(stripHtml(e.description));
    if (!description) continue;
    const nativeCats = new Set();
    for (const c of e.categories) {
      const mapped = NEWS_CATEGORY_MAP[c.toLowerCase()];
      if (mapped) mapped.forEach((m) => nativeCats.add(m));
    }
    const categorias = nativeCats.size ? [...nativeCats] : [...categorizeByKeywords(`${e.title} ${description}`)];
    if (categorias.length === 0) continue;
    out.push({
      id: slugId(fuente, e.link),
      tipo: 'noticia',
      titulo: decodeEntities(e.title),
      resumen: description,
      autores: [],
      categorias,
      subcategorias: subcategoriasFromKeywords(categorias, `${e.title} ${description}`),
      fecha: fecha.toISOString(),
      fuente,
      url: e.link,
      licencia: 'Ver fuente original',
      score: computeScore({ fuente, fecha: fecha.toISOString(), refDate }),
    });
  }
  return out;
}

async function fetchNews(year, month, refDate) {
  const all = [];
  let failedFeeds = 0;
  let lastError = null;
  for (const feed of RSS_FEEDS) {
    try {
      const items = await fetchRssFeed(feed.fuente, feed.url, year, month, refDate);
      all.push(...items);
    } catch (err) {
      console.error(`  ✗ ${feed.fuente}: ${err.message}`);
      failedFeeds++;
      lastError = err;
    }
  }
  // Distinto de "0 ítems porque el mes es antiguo y los RSS no tienen
  // histórico" (eso no pasa por el catch, es un resultado válido con pocas
  // o ninguna entrada dentro del rango). Aquí solo contamos fallos reales
  // de red/parseo de los 4 feeds.
  if (failedFeeds === RSS_FEEDS.length) {
    throw new Error(`los ${RSS_FEEDS.length} feeds fallaron; último: ${lastError?.message}`);
  }
  return all;
}

// ---------------------------------------------------------------------------
// Deduplicación global (por DOI y por título normalizado)
// ---------------------------------------------------------------------------

function dedupeItems(items) {
  const byDoi = new Map();
  const byTitle = new Map();
  const out = [];

  for (const item of items) {
    const doiKey = item.doi ? normalizeDoi(item.doi) : null;
    const titleKey = normalizeTitleKey(item.titulo);

    const existingKey = (doiKey && byDoi.get(doiKey)) ?? byTitle.get(titleKey);
    if (existingKey !== undefined) {
      const existing = out[existingKey];
      // Nos quedamos con el de mayor score, mezclando categorías y subcategorías.
      existing.categorias = [...new Set([...existing.categorias, ...item.categorias])];
      existing.subcategorias = [...new Set([...existing.subcategorias, ...item.subcategorias])];
      if (item.score > existing.score) {
        const idx = existingKey;
        out[idx] = { ...item, categorias: existing.categorias, subcategorias: existing.subcategorias };
      }
      continue;
    }

    const idx = out.length;
    out.push(item);
    if (doiKey) byDoi.set(doiKey, idx);
    byTitle.set(titleKey, idx);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Diagnóstico: pool de candidatos por subcategoría antes del cap
// ---------------------------------------------------------------------------

/**
 * Imprime, para cada categoría con subcategorías definidas, cuántos
 * candidatos hay por subcategoría ANTES de aplicar capByCategory. Sirve para
 * distinguir "esta subcategoría tiene pocos ítems porque el cap los corta"
 * de "la ingesta solo encuentra esto". Genérico: funciona para cualquier
 * categoría que en el futuro tenga entrada en SUBCATEGORIES.
 */
function logSubcategoryPools(items, mesKey) {
  for (const categoria of Object.keys(SUBCATEGORIES)) {
    const enCategoria = items.filter((it) => it.categorias.includes(categoria));
    if (enCategoria.length === 0) continue;
    const porSubcat = {};
    let sinSubcat = 0;
    for (const it of enCategoria) {
      if (it.subcategorias.length === 0) {
        sinSubcat++;
      } else {
        for (const s of it.subcategorias) porSubcat[s] = (porSubcat[s] || 0) + 1;
      }
    }
    console.log(`\n  Pool pre-cap ${categoria} (${mesKey}): ${enCategoria.length} ítems candidatos`);
    for (const sub of SUBCATEGORIES[categoria]) {
      console.log(`    ${sub.padEnd(28)} ${porSubcat[sub] || 0}`);
    }
    console.log(`    ${'(sin subcategoría)'.padEnd(28)} ${sinSubcat}`);
  }
}

// ---------------------------------------------------------------------------
// Limitar a ~150 ítems por categoría y mes, ordenados por score
// ---------------------------------------------------------------------------

// En categorías con subcategorías definidas, cada subcategoría se reserva
// hasta sus QUOTA_PER_SUBCATEGORIA mejores ítems por score antes de rellenar
// el resto del cap con los mejores globales. Sin esto, subcategorías con
// pool pequeño (p. ej. bases-de-datos) quedan aplastadas por las grandes
// (p. ej. ia-y-aprendizaje-automatico) aunque tengan candidatos de sobra.
const QUOTA_PER_SUBCATEGORIA = 8;

function capByCategory(items) {
  // Para cada categoría, quedarnos solo con sus ~150 mejores ítems. Un ítem
  // multi-categoría puede sobrevivir por más de una categoría, pero su lista
  // `categorias` final se recorta a aquellas en las que realmente entró en el
  // top, para que el recuento por categoría nunca supere MAX_PER_CATEGORY.
  const topIdsByCategory = new Map();
  for (const categoria of CATEGORIES) {
    const pool = items.filter((it) => it.categorias.includes(categoria));
    const subcats = SUBCATEGORIES[categoria];
    let top;
    if (subcats && subcats.length > 0) {
      const reservedIds = new Set();
      const reserved = [];
      for (const sub of subcats) {
        const porSubcat = pool
          .filter((it) => it.subcategorias.includes(sub) && !reservedIds.has(it.id))
          .sort((a, b) => b.score - a.score)
          .slice(0, QUOTA_PER_SUBCATEGORIA);
        for (const it of porSubcat) {
          reservedIds.add(it.id);
          reserved.push(it);
        }
      }
      const relleno = pool
        .filter((it) => !reservedIds.has(it.id))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(0, MAX_PER_CATEGORY - reserved.length));
      top = [...reserved, ...relleno].sort((a, b) => b.score - a.score).slice(0, MAX_PER_CATEGORY);
    } else {
      top = pool.sort((a, b) => b.score - a.score).slice(0, MAX_PER_CATEGORY);
    }
    topIdsByCategory.set(categoria, new Set(top.map((it) => it.id)));
  }

  const result = [];
  for (const item of items) {
    const prunedCategorias = CATEGORIES.filter((c) => topIdsByCategory.get(c).has(item.id));
    if (prunedCategorias.length === 0) continue;
    // Las subcategorías son actualmente solo de informatica: si esa
    // categoría no sobrevive el cap para este ítem, sus subcategorías dejan
    // de tener categoría a la que pertenecer.
    const subcategorias = prunedCategorias.includes('informatica') ? item.subcategorias : [];
    result.push({ ...item, categorias: prunedCategorias, subcategorias });
  }
  return result.sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------
// Índice ligero global (últimos MONTHS_TO_KEEP meses)
// ---------------------------------------------------------------------------

async function rebuildIndex(currentYear, currentMonth) {
  await mkdir(ITEMS_DIR, { recursive: true });
  const files = (await readdir(ITEMS_DIR)).filter((f) => /^\d{4}-\d{2}\.json$/.test(f));

  const oldestAllowed = monthsAgo(currentYear, currentMonth, MONTHS_TO_KEEP - 1);
  const oldestKey = monthKey(oldestAllowed.year, oldestAllowed.month);

  const kept = [];
  for (const file of files.sort()) {
    const key = file.replace('.json', '');
    if (key < oldestKey) {
      continue; // shard antiguo: se ignora en el índice (borrado por separado)
    }
    kept.push(file);
  }

  const indexItems = [];
  for (const file of kept) {
    const raw = JSON.parse(await readFile(path.join(ITEMS_DIR, file), 'utf8'));
    for (const item of raw.items) {
      const { resumen, autores, ...rest } = item;
      // Fragmento corto del resumen para que la tarjeta pinte texto real
      // desde el índice, sin esperar al shard mensual (crítico para LCP).
      indexItems.push({ ...rest, snippet: truncate(resumen, SNIPPET_MAX_CHARS) });
    }
  }
  indexItems.sort((a, b) => (a.fecha < b.fecha ? 1 : -1));

  const index = {
    generadoEn: new Date().toISOString(),
    meses: kept.map((f) => f.replace('.json', '')).sort(),
    total: indexItems.length,
    items: indexItems,
  };
  await writeFile(INDEX_PATH, JSON.stringify(index), 'utf8');
  return index;
}

async function pruneOldShards(currentYear, currentMonth) {
  await mkdir(ITEMS_DIR, { recursive: true });
  const files = (await readdir(ITEMS_DIR)).filter((f) => /^\d{4}-\d{2}\.json$/.test(f));
  const oldestAllowed = monthsAgo(currentYear, currentMonth, MONTHS_TO_KEEP - 1);
  const oldestKey = monthKey(oldestAllowed.year, oldestAllowed.month);
  const removed = [];
  for (const file of files) {
    const key = file.replace('.json', '');
    if (key < oldestKey) {
      const { unlink } = await import('node:fs/promises');
      await unlink(path.join(ITEMS_DIR, file));
      removed.push(file);
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function ingestMonth(monthArg) {
  const { year, month } = parseMonthArg(monthArg);
  const key = monthKey(year, month);
  const last = lastDayOfMonth(year, month);
  const now = new Date();
  const isCurrentMonth = year === now.getUTCFullYear() && month === now.getUTCMonth() + 1;
  const refDate = isCurrentMonth ? now : new Date(Date.UTC(year, month - 1, last, 23, 59, 59));

  console.log(`\n=== Ingesta ${key} ===`);
  const stats = [];

  console.log('→ arXiv…');
  const arxivItems = await runSource('arXiv', stats, () => fetchArxiv(year, month, refDate));
  if (arxivCircuitOpen) {
    // El disyuntor se rindió a media ingesta: lo que se recogió antes de
    // abrirse es parcial, no un éxito. Que cuente como fuente fallida para
    // la verificación de cordura en CI (ver scripts/ci-sanity-check.mjs).
    const arxivStat = stats.find((s) => s.fuente === 'arXiv');
    if (arxivStat) {
      arxivStat.ok = false;
      arxivStat.error = arxivStat.error
        ? `${arxivStat.error}; disyuntor abierto por 429 sostenido (cobertura parcial)`
        : 'disyuntor abierto por 429 sostenido (cobertura parcial)';
    }
  }

  console.log('→ OpenAlex…');
  const openAlexItems = await runSource('OpenAlex', stats, () => fetchOpenAlex(year, month, refDate));

  console.log('→ bioRxiv…');
  const bioRxivItems = await runSource('bioRxiv', stats, () => fetchBioRxiv(year, month, refDate));

  console.log('→ medRxiv…');
  const medRxivItems = await runSource('medRxiv', stats, () => fetchMedRxiv(year, month, refDate));

  console.log('→ Europe PMC…');
  const europePmcItems = await runSource('Europe PMC', stats, () => fetchEuropePmc(year, month, refDate));

  console.log('→ RSS de noticias…');
  const newsItems = await runSource('RSS noticias', stats, () => fetchNews(year, month, refDate));

  const all = [...arxivItems, ...openAlexItems, ...bioRxivItems, ...medRxivItems, ...europePmcItems, ...newsItems];
  const deduped = dedupeItems(all);
  logSubcategoryPools(deduped, key);
  const capped = capByCategory(deduped);

  await mkdir(ITEMS_DIR, { recursive: true });
  const outPath = path.join(ITEMS_DIR, `${key}.json`);
  const payload = {
    mes: key,
    generadoEn: new Date().toISOString(),
    total: capped.length,
    items: capped,
  };
  await writeFile(outPath, JSON.stringify(payload), 'utf8');

  const porCategoria = {};
  for (const categoria of CATEGORIES) {
    porCategoria[categoria] = capped.filter((it) => it.categorias.includes(categoria)).length;
  }

  return { key, stats, crudos: all.length, dedupeados: deduped.length, final: capped.length, porCategoria };
}

function printSummary(results) {
  console.log('\n=== Resumen de ingesta ===');
  for (const r of results) {
    console.log(`\nMes ${r.key}: ${r.crudos} ítems crudos → ${r.dedupeados} tras deduplicar → ${r.final} finales (cap ~150/categoría)`);
    for (const s of r.stats) {
      const estado = s.ok ? 'OK' : `ERROR (${s.error})`;
      console.log(`  ${s.fuente.padEnd(14)} ${String(s.normalizados).padStart(5)} ítems  [${estado}]`);
    }
  }
}

/**
 * Resumen máquina-legible del run, para el chequeo de cordura y el resumen
 * de job en CI (ver scripts/ci-sanity-check.mjs). No es dato del proyecto:
 * se sobreescribe en cada ejecución y no se commitea (ver .gitignore).
 */
async function writeIngestSummary(results) {
  const summaryPath = path.join(ROOT, '.ingest-summary.json');
  const payload = {
    generadoEn: new Date().toISOString(),
    meses: results.map((r) => ({
      mes: r.key,
      crudos: r.crudos,
      dedupeados: r.dedupeados,
      final: r.final,
      fuentes: r.stats.map((s) => ({ fuente: s.fuente, ok: s.ok, normalizados: s.normalizados, error: s.error })),
      porCategoria: r.porCategoria,
    })),
  };
  await writeFile(summaryPath, JSON.stringify(payload, null, 2), 'utf8');
}

async function main() {
  const args = process.argv.slice(2);
  const months = args.length > 0 ? args : [undefined];

  const results = [];
  for (const monthArg of months) {
    const result = await ingestMonth(monthArg);
    results.push(result);
  }

  const now = new Date();
  await pruneOldShards(now.getUTCFullYear(), now.getUTCMonth() + 1);
  const index = await rebuildIndex(now.getUTCFullYear(), now.getUTCMonth() + 1);
  console.log(`\n→ index.json actualizado: ${index.total} ítems en ${index.meses.length} meses.`);

  printSummary(results);
  await writeIngestSummary(results);
}

main().catch((err) => {
  console.error('Fallo fatal en la ingesta:', err);
  process.exitCode = 1;
});
