import { CATEGORIES } from "../types";
import { CATEGORY_LABELS, SUBCATEGORY_LABELS } from "../lib/labels";
import { SUBCATEGORIES } from "../../scripts/taxonomy.mjs";

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

interface IndexEntry {
  id: string;
  tipo: "paper" | "noticia";
  titulo: string;
  /** Máx. 140 caracteres, recortado del resumen. Disponible sin cargar el shard. */
  snippet: string;
  categorias: string[];
  subcategorias: string[];
  fecha: string;
  fuente: string;
  url: string;
  doi?: string;
  licencia?: string;
  score: number;
}

interface FullItem extends IndexEntry {
  resumen: string;
  autores: string[];
}

interface IndexFile {
  generadoEn: string;
  meses: string[];
  total: number;
  items: IndexEntry[];
}

interface ShardFile {
  mes: string;
  generadoEn: string;
  total: number;
  items: FullItem[];
}

interface AppState {
  q: string;
  cats: Set<string>;
  subs: Set<string>;
  tipo: "todos" | "paper" | "noticia";
  desde: string;
  hasta: string;
  orden: "relevancia" | "fecha";
}

// ---------------------------------------------------------------------------
// Constantes / helpers
// ---------------------------------------------------------------------------

const BASE = import.meta.env.BASE_URL;
const PAGE_SIZE = 24;
// La primera página es más pequeña que las siguientes: menos trabajo de
// layout antes del primer pintado real y menos probabilidad de necesitar
// dos shards mensuales a la vez para completar los resúmenes visibles.
const INITIAL_PAGE_SIZE = 12;

const monthOf = (fecha: string) => fecha.slice(0, 7);

function escapeHtml(str: string): string {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function formatDate(fecha: string): string {
  const d = new Date(fecha);
  if (Number.isNaN(d.getTime())) return fecha;
  return d.toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
}

// ---------------------------------------------------------------------------
// Datos: índice ligero + shards mensuales bajo demanda
// ---------------------------------------------------------------------------

let indexItems: IndexEntry[] = [];
let availableMonths: string[] = [];
const shardCache = new Map<string, Map<string, FullItem>>();
const shardPromises = new Map<string, Promise<void>>();

async function loadIndex(): Promise<void> {
  const res = await fetch(`${BASE}data/index.json`);
  if (!res.ok) throw new Error(`No se pudo cargar el índice: HTTP ${res.status}`);
  const data: IndexFile = await res.json();
  indexItems = data.items;
  availableMonths = data.meses;
}

function loadShard(month: string): Promise<void> {
  if (shardCache.has(month)) return Promise.resolve();
  const existing = shardPromises.get(month);
  if (existing) return existing;
  const p = fetch(`${BASE}data/items/${month}.json`)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((data: ShardFile) => {
      const map = new Map<string, FullItem>();
      for (const it of data.items) map.set(it.id, it);
      shardCache.set(month, map);
    })
    .catch((err) => {
      console.error(`No se pudo cargar el shard ${month}:`, err);
      shardCache.set(month, new Map()); // evita reintentar en bucle; el fallback de UI cubre el hueco
    });
  shardPromises.set(month, p);
  return p;
}

function getFullItem(entry: IndexEntry): FullItem | null {
  return shardCache.get(monthOf(entry.fecha))?.get(entry.id) ?? null;
}

// ---------------------------------------------------------------------------
// Estado + URL
// ---------------------------------------------------------------------------

function parseStateFromUrl(): AppState {
  const p = new URLSearchParams(location.search);
  const cats = new Set((p.get("cat") ?? "").split(",").filter(Boolean));
  const subs = new Set((p.get("sub") ?? "").split(",").filter(Boolean));
  const tipo = (p.get("tipo") as AppState["tipo"]) || "todos";
  return {
    q: p.get("q") ?? "",
    cats,
    subs: cats.has("informatica") ? subs : new Set(),
    tipo: tipo === "paper" || tipo === "noticia" ? tipo : "todos",
    desde: p.get("desde") ?? "",
    hasta: p.get("hasta") ?? "",
    // Por defecto "fecha": la primera página cae casi siempre dentro de un
    // solo shard mensual (crítico para el LCP bajo red lenta). El selector
    // sigue permitiendo cambiar a Relevancia cuando se quiera.
    orden: p.get("orden") === "relevancia" ? "relevancia" : "fecha",
  };
}

function syncStateToUrl(state: AppState): void {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.cats.size) p.set("cat", [...state.cats].join(","));
  if (state.subs.size) p.set("sub", [...state.subs].join(","));
  if (state.tipo !== "todos") p.set("tipo", state.tipo);
  if (state.desde) p.set("desde", state.desde);
  if (state.hasta) p.set("hasta", state.hasta);
  if (state.orden !== "fecha") p.set("orden", state.orden);
  const qs = p.toString();
  history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
}

const state: AppState = parseStateFromUrl();

// ---------------------------------------------------------------------------
// Filtrado + orden
// ---------------------------------------------------------------------------

function matches(entry: IndexEntry, s: AppState, { ignoreSubs = false } = {}): boolean {
  if (s.tipo !== "todos" && entry.tipo !== s.tipo) return false;
  if (s.cats.size > 0 && !entry.categorias.some((c) => s.cats.has(c))) return false;

  if (!ignoreSubs && s.subs.size > 0 && entry.categorias.includes("informatica")) {
    if (!entry.subcategorias.some((sub) => s.subs.has(sub))) return false;
  }

  const mes = monthOf(entry.fecha);
  if (s.desde && mes < s.desde) return false;
  if (s.hasta && mes > s.hasta) return false;

  if (s.q) {
    const q = s.q.toLowerCase();
    const titleMatch = entry.titulo.toLowerCase().includes(q);
    if (!titleMatch) {
      const full = getFullItem(entry);
      // El snippet es un prefijo del resumen completo: si coincide ahí, coincide
      // también en el resumen. Sirve de aproximación mientras el shard no ha
      // cargado, sin que la búsqueda "parpadee" al llegar el resumen completo.
      const resumenMatch = full ? full.resumen.toLowerCase().includes(q) : entry.snippet.toLowerCase().includes(q);
      if (!resumenMatch) return false;
    }
  }

  return true;
}

function computeFiltered(s: AppState): IndexEntry[] {
  const out = indexItems.filter((e) => matches(e, s));
  out.sort((a, b) => {
    if (s.orden === "fecha") return b.fecha.localeCompare(a.fecha);
    if (b.score !== a.score) return b.score - a.score;
    return b.fecha.localeCompare(a.fecha);
  });
  return out;
}

function computeSubcatCounts(s: AppState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of indexItems) {
    if (!entry.categorias.includes("informatica")) continue;
    if (!matches(entry, s, { ignoreSubs: true })) continue;
    for (const sub of entry.subcategorias) counts[sub] = (counts[sub] || 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------

const $ = <T extends Element = Element>(sel: string) => document.querySelector<T>(sel)!;

const el = {
  search: $<HTMLInputElement>("#search-input"),
  categoryChips: $("#category-chips"),
  subcatRow: $<HTMLDivElement>("#subcat-row"),
  dateFrom: $<HTMLInputElement>("#date-from"),
  dateTo: $<HTMLInputElement>("#date-to"),
  sortSelect: $<HTMLSelectElement>("#sort-select"),
  clearFilters: $("#clear-filters"),
  resultsCount: $("#results-count"),
  resultsEmpty: $("#results-empty"),
  resultsEmptyDetail: $("#results-empty-detail"),
  resultsEmptyClear: $("#results-empty-clear"),
  grid: $("#results-grid"),
  sentinel: $("#scroll-sentinel"),
  themeToggle: $("#theme-toggle"),
  themeIconDark: $("#theme-icon-dark"),
  themeIconLight: $("#theme-icon-light"),
  panelOverlay: $("#panel-overlay"),
  panel: $<HTMLElement>("#panel"),
  panelContent: $("#panel-content"),
  panelClose: $("#panel-close"),
};

// ---------------------------------------------------------------------------
// Render: tarjetas + scroll infinito
// ---------------------------------------------------------------------------

let filteredList: IndexEntry[] = [];
let renderedCount = 0;
let renderToken = 0; // invalida páginas en vuelo si los filtros cambian antes de que terminen de cargar

function categoryDotStyle(cat: string): string {
  return `--cat-color: var(--cat-${cat})`;
}

function renderCard(entry: IndexEntry): HTMLElement {
  const full = getFullItem(entry);
  const article = document.createElement("article");
  article.className =
    "card group flex cursor-pointer flex-col gap-2 rounded-xl border p-4 transition-colors focus-visible:border-[var(--brand)]";
  article.tabIndex = 0;
  article.dataset.id = entry.id;

  const primaryCat = entry.categorias[0];
  const catLabel = primaryCat ? CATEGORY_LABELS[primaryCat] ?? primaryCat : "";

  article.innerHTML = `
    ${
      primaryCat
        ? `<div class="cat-text flex items-center gap-1.5 text-xs font-medium" style="${categoryDotStyle(primaryCat)}">
             <span class="cat-dot inline-block size-1.5 rounded-full"></span>${escapeHtml(catLabel)}
           </div>`
        : ""
    }
    <h3 class="text-sm font-semibold leading-snug">${escapeHtml(entry.titulo)}</h3>
    <p class="card-resumen line-clamp-3 min-h-[3.6em] flex-1 text-xs text-[var(--text-secondary)]" data-resumen>${escapeHtml(
      full ? full.resumen : entry.snippet
    )}</p>
    <div class="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
      <span>${escapeHtml(entry.fuente)}</span>
      <span>${formatDate(entry.fecha)}</span>
    </div>
  `;
  article.addEventListener("click", () => openPanel(entry));
  article.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openPanel(entry);
    }
  });
  return article;
}

// Rellena el resumen de una tarjeta ya pintada en cuanto su shard mensual
// termina de cargar, sin volver a montar la tarjeta ni desplazar el layout
// (el <p> ya reserva la altura de 3 líneas mientras está en skeleton).
function fillCardResumen(entry: IndexEntry): void {
  const full = getFullItem(entry);
  if (!full) return;
  const p = el.grid.querySelector<HTMLParagraphElement>(`[data-id="${entry.id}"] [data-resumen]`);
  if (!p) return;
  p.textContent = full.resumen;
}

async function renderNextPage(): Promise<void> {
  if (renderedCount >= filteredList.length) return;
  const myToken = renderToken;
  const isFirstPage = renderedCount === 0;
  const pageSize = isFirstPage ? INITIAL_PAGE_SIZE : PAGE_SIZE;
  const page = filteredList.slice(renderedCount, renderedCount + pageSize);
  renderedCount += page.length;

  // Pinta las tarjetas al instante con los datos ya disponibles del índice
  // (título, categoría, fuente, fecha) y un skeleton en el resumen: no hace
  // falta esperar a los shards mensuales para que el usuario vea contenido.
  const frag = document.createDocumentFragment();
  for (const entry of page) frag.appendChild(renderCard(entry));
  el.grid.appendChild(frag);

  const entriesByMonth = new Map<string, IndexEntry[]>();
  for (const entry of page) {
    const m = monthOf(entry.fecha);
    let bucket = entriesByMonth.get(m);
    if (!bucket) {
      bucket = [];
      entriesByMonth.set(m, bucket);
    }
    bucket.push(entry);
  }
  const monthEntries = [...entriesByMonth.entries()];

  const fillMonth = async ([month, entries]: [string, IndexEntry[]]) => {
    await loadShard(month);
    if (myToken !== renderToken) return; // los filtros cambiaron mientras cargábamos; la rejilla ya se limpió
    for (const entry of entries) fillCardResumen(entry);
  };

  if (isFirstPage && monthEntries.length > 1) {
    // La primera página es la crítica para LCP bajo ancho de banda limitado:
    // pedir los shards en paralelo reparte el throttling entre los dos y
    // retrasa el primer texto real. En cambio, cargarlos en orden (el mes con
    // más tarjetas primero) deja que ese texto se pinte en cuanto llega el
    // suyo, sin esperar al otro. En páginas siguientes (scroll, ya
    // interactivo) el paralelismo normal es mejor y no afecta a LCP.
    monthEntries.sort((a, b) => b[1].length - a[1].length);
    for (const me of monthEntries) await fillMonth(me);
  } else {
    await Promise.all(monthEntries.map(fillMonth));
  }
}

function emptyStateMessage(s: AppState): string {
  if (s.tipo === "noticia" && (s.desde || s.hasta)) {
    return "Los RSS de noticias solo guardan sus publicaciones más recientes: no tienen histórico. Prueba a quitar el rango de fechas o el filtro de noticias.";
  }
  if (s.q) {
    return "Prueba con otros términos de búsqueda o quita algún filtro.";
  }
  return "Prueba a ampliar el rango de fechas o quitar alguna categoría.";
}

function renderAll(): void {
  renderToken++;
  el.grid.innerHTML = "";
  el.grid.setAttribute("aria-busy", "false");
  renderedCount = 0;
  filteredList = computeFiltered(state);

  el.resultsCount.textContent = `${filteredList.length} resultado${filteredList.length === 1 ? "" : "s"}`;

  if (filteredList.length === 0) {
    el.grid.classList.add("hidden");
    el.resultsEmpty.classList.remove("hidden");
    el.resultsEmpty.classList.add("flex");
    el.resultsEmptyDetail.textContent = emptyStateMessage(state);
    return;
  }

  el.resultsEmpty.classList.add("hidden");
  el.resultsEmpty.classList.remove("flex");
  el.grid.classList.remove("hidden");
  void renderNextPage();
  void maybeEagerLoadForSearch();
}

// Búsqueda por resumen: el índice no trae resumen, así que al buscar
// precargamos los shards del rango visible para que la búsqueda no se quede
// corta mientras el scroll infinito no ha llegado hasta ahí.
async function maybeEagerLoadForSearch(): Promise<void> {
  if (!state.q) return;
  const months = availableMonths.filter((m) => (!state.desde || m >= state.desde) && (!state.hasta || m <= state.hasta));
  // Solo los meses que aún no están en caché justifican una re-renderización;
  // si ya estaban todos cargados (p. ej. porque esta misma función ya corrió
  // una vez), no hay nada nuevo que mostrar y hay que cortar aquí — si no,
  // renderAll() -> maybeEagerLoadForSearch() -> renderAll() se re-dispara sin
  // fin en cuanto todos los shards están cacheados.
  const missing = months.filter((m) => !shardCache.has(m));
  if (missing.length === 0) return;
  const myToken = renderToken;
  await Promise.all(missing.map(loadShard));
  if (myToken !== renderToken) return;
  renderAll();
}

const scrollObserver = new IntersectionObserver(
  (entries) => {
    if (entries.some((e) => e.isIntersecting)) void renderNextPage();
  },
  { rootMargin: "600px" }
);
scrollObserver.observe(el.sentinel);

// ---------------------------------------------------------------------------
// Chips de categoría
// ---------------------------------------------------------------------------

function updateCategoryChipsUI(): void {
  el.categoryChips.querySelectorAll<HTMLButtonElement>("[data-cat]").forEach((btn) => {
    const cat = btn.dataset.cat!;
    btn.setAttribute("aria-pressed", String(state.cats.has(cat)));
  });
}

el.categoryChips.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-cat]");
  if (!btn) return;
  const cat = btn.dataset.cat!;
  if (state.cats.has(cat)) {
    state.cats.delete(cat);
    if (cat === "informatica") state.subs.clear();
  } else {
    state.cats.add(cat);
  }
  updateCategoryChipsUI();
  renderSubcatRow();
  syncStateToUrl(state);
  renderAll();
});

// ---------------------------------------------------------------------------
// Chips de subcategoría (solo con informática seleccionada)
// ---------------------------------------------------------------------------

function renderSubcatRow(): void {
  if (!state.cats.has("informatica")) {
    el.subcatRow.classList.add("hidden");
    el.subcatRow.classList.remove("flex");
    el.subcatRow.innerHTML = "";
    return;
  }

  const counts = computeSubcatCounts(state);
  const subcats: string[] = (SUBCATEGORIES as Record<string, string[]>).informatica ?? [];

  el.subcatRow.innerHTML = subcats
    .map((sub) => {
      const count = counts[sub] ?? 0;
      const pressed = state.subs.has(sub);
      return `<button type="button" data-sub="${sub}" class="subcat-chip rounded-full border px-3 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--brand)]" aria-pressed="${pressed}" ${count === 0 ? "disabled" : ""}>${escapeHtml(SUBCATEGORY_LABELS[sub] ?? sub)} <span class="text-[var(--text-muted)]">${count}</span></button>`;
    })
    .join("");

  el.subcatRow.classList.remove("hidden");
  el.subcatRow.classList.add("flex");
}

el.subcatRow.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-sub]");
  if (!btn || btn.disabled) return;
  const sub = btn.dataset.sub!;
  if (state.subs.has(sub)) state.subs.delete(sub);
  else state.subs.add(sub);
  renderSubcatRow();
  syncStateToUrl(state);
  renderAll();
});

// ---------------------------------------------------------------------------
// Tipo / fechas / orden / búsqueda / limpiar
// ---------------------------------------------------------------------------

document.querySelectorAll<HTMLButtonElement>(".tipo-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.tipo = btn.dataset.tipo as AppState["tipo"];
    document
      .querySelectorAll<HTMLButtonElement>(".tipo-btn")
      .forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    syncStateToUrl(state);
    renderAll();
  });
});

el.dateFrom.addEventListener("change", () => {
  state.desde = el.dateFrom.value;
  syncStateToUrl(state);
  renderSubcatRow();
  renderAll();
});

el.dateTo.addEventListener("change", () => {
  state.hasta = el.dateTo.value;
  syncStateToUrl(state);
  renderSubcatRow();
  renderAll();
});

el.sortSelect.addEventListener("change", () => {
  state.orden = el.sortSelect.value as AppState["orden"];
  syncStateToUrl(state);
  renderAll();
});

let searchDebounce: number | undefined;
el.search.addEventListener("input", () => {
  window.clearTimeout(searchDebounce);
  searchDebounce = window.setTimeout(() => {
    state.q = el.search.value.trim();
    syncStateToUrl(state);
    renderSubcatRow();
    renderAll();
  }, 200);
});

function clearFilters(): void {
  state.q = "";
  state.cats.clear();
  state.subs.clear();
  state.tipo = "todos";
  state.desde = "";
  state.hasta = "";
  state.orden = "fecha";

  el.search.value = "";
  el.dateFrom.value = "";
  el.dateTo.value = "";
  el.sortSelect.value = "fecha";
  document.querySelectorAll<HTMLButtonElement>(".tipo-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tipo === "todos")));

  updateCategoryChipsUI();
  renderSubcatRow();
  syncStateToUrl(state);
  renderAll();
}

el.clearFilters.addEventListener("click", clearFilters);
el.resultsEmptyClear.addEventListener("click", clearFilters);

// ---------------------------------------------------------------------------
// Panel lateral
// ---------------------------------------------------------------------------

let lastFocusedCard: HTMLElement | null = null;

async function openPanel(entry: IndexEntry): Promise<void> {
  lastFocusedCard = document.activeElement as HTMLElement;
  await loadShard(monthOf(entry.fecha));
  const full = getFullItem(entry);

  const catsHtml = entry.categorias
    .map(
      (c) =>
        `<span class="cat-text inline-flex items-center gap-1 text-xs font-medium" style="${categoryDotStyle(c)}"><span class="cat-dot inline-block size-1.5 rounded-full"></span>${escapeHtml(CATEGORY_LABELS[c] ?? c)}</span>`
    )
    .join("");

  const subcatsHtml = full?.subcategorias?.length
    ? `<div class="mt-1 flex flex-wrap gap-2">${full.subcategorias
        .map((s) => `<span class="text-[11px] text-[var(--text-muted)]">${escapeHtml(SUBCATEGORY_LABELS[s] ?? s)}</span>`)
        .join("")}</div>`
    : "";

  el.panelContent.innerHTML = `
    <div class="flex flex-wrap gap-2">${catsHtml}</div>
    ${subcatsHtml}
    <h2 class="mt-2 text-lg font-semibold leading-snug">${escapeHtml(entry.titulo)}</h2>
    <p class="mt-1 text-xs text-[var(--text-muted)]">${escapeHtml(entry.fuente)} · ${formatDate(entry.fecha)}${
      entry.licencia ? ` · ${escapeHtml(entry.licencia)}` : ""
    }</p>
    <p class="mt-4 whitespace-pre-line text-sm leading-relaxed text-[var(--text-secondary)]">${
      full?.resumen ? escapeHtml(full.resumen) : "Resumen no disponible."
    }</p>
    ${
      full?.autores?.length
        ? `<p class="mt-4 text-xs font-medium text-[var(--text-muted)]">Autores</p><p class="text-sm">${escapeHtml(full.autores.join(", "))}</p>`
        : ""
    }
    ${
      entry.doi
        ? `<p class="mt-4 text-xs font-medium text-[var(--text-muted)]">DOI</p><a href="https://doi.org/${escapeHtml(entry.doi)}" target="_blank" rel="noopener">${escapeHtml(entry.doi)}</a>`
        : ""
    }
    <a href="${entry.url}" target="_blank" rel="noopener" class="btn-brand mt-6 inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium">
      Ver original
      <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17 17 7M9 7h8v8"/></svg>
    </a>
  `;

  el.panel.classList.remove("translate-x-full");
  el.panel.removeAttribute("inert");
  el.panel.setAttribute("aria-hidden", "false");
  el.panelOverlay.classList.remove("hidden");
  el.panelOverlay.setAttribute("aria-hidden", "false");
  el.panelClose.focus();
}

function closePanel(): void {
  if (el.panel.getAttribute("aria-hidden") === "true") return;
  el.panel.classList.add("translate-x-full");
  el.panel.setAttribute("inert", "");
  el.panel.setAttribute("aria-hidden", "true");
  el.panelOverlay.classList.add("hidden");
  el.panelOverlay.setAttribute("aria-hidden", "true");
  lastFocusedCard?.focus();
  lastFocusedCard = null;
}

// Trampa de foco: mientras el panel está abierto, Tab/Shift+Tab no deben
// escapar hacia el resto de la página.
el.panel.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const focusables = Array.from(
    el.panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')
  );
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

el.panelClose.addEventListener("click", closePanel);
el.panelOverlay.addEventListener("click", closePanel);

// ---------------------------------------------------------------------------
// Atajos globales de teclado
// ---------------------------------------------------------------------------

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closePanel();
    return;
  }
  if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && el.panel.getAttribute("aria-hidden") === "true") {
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    const isEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
    if (!isEditable) {
      e.preventDefault();
      el.search.focus();
    }
  }
});

// ---------------------------------------------------------------------------
// Navegación por flechas dentro del grid de resultados
// ---------------------------------------------------------------------------

function gridColumnCount(): number {
  const cols = getComputedStyle(el.grid).gridTemplateColumns.split(" ").filter(Boolean);
  return cols.length || 1;
}

const GRID_ARROW_KEYS = new Set(["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home", "End"]);

el.grid.addEventListener("keydown", (e) => {
  if (!GRID_ARROW_KEYS.has(e.key)) return;
  const card = (e.target as HTMLElement).closest<HTMLElement>(".card");
  if (!card) return;

  const cards = Array.from(el.grid.querySelectorAll<HTMLElement>(".card"));
  const idx = cards.indexOf(card);
  if (idx === -1) return;

  const cols = gridColumnCount();
  let next = idx;
  switch (e.key) {
    case "ArrowRight":
      next = Math.min(idx + 1, cards.length - 1);
      break;
    case "ArrowLeft":
      next = Math.max(idx - 1, 0);
      break;
    case "ArrowDown":
      next = Math.min(idx + cols, cards.length - 1);
      break;
    case "ArrowUp":
      next = Math.max(idx - cols, 0);
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = cards.length - 1;
      break;
  }
  if (next !== idx) {
    e.preventDefault();
    cards[next]?.focus();
  }
});

// ---------------------------------------------------------------------------
// Tema claro/oscuro
// ---------------------------------------------------------------------------

function updateThemeIcon(): void {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  el.themeIconDark.classList.toggle("hidden", !isDark);
  el.themeIconLight.classList.toggle("hidden", isDark);
}

el.themeToggle.addEventListener("click", () => {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const next = isDark ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try {
    localStorage.setItem("cheeking-theme", next);
  } catch {}
  updateThemeIcon();
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

async function init(): Promise<void> {
  updateThemeIcon();

  el.search.value = state.q;
  el.dateFrom.value = state.desde;
  el.dateTo.value = state.hasta;
  el.sortSelect.value = state.orden;
  document.querySelectorAll<HTMLButtonElement>(".tipo-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tipo === state.tipo)));
  updateCategoryChipsUI();

  try {
    await loadIndex();
  } catch (err) {
    console.error(err);
    el.resultsCount.textContent = "";
    el.grid.classList.add("hidden");
    el.resultsEmpty.classList.remove("hidden");
    el.resultsEmpty.classList.add("flex");
    el.resultsEmptyDetail.textContent = "No se pudo cargar el índice de contenidos. Recarga la página en unos minutos.";
    return;
  }

  renderSubcatRow();
  renderAll();
}

void init();
