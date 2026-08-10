export const CATEGORIES = [
  'informatica',
  'matematicas',
  'fisica',
  'biologia',
  'quimica',
  'astronomia',
  'ciencia-datos',
  'neurociencia',
  'ciencias-tierra',
] as const;

export type Categoria = (typeof CATEGORIES)[number];

export type Tipo = 'paper' | 'noticia';

export interface Item {
  id: string;
  tipo: Tipo;
  titulo: string;
  /** Máx. 1200 caracteres. Solo resumen/abstract, nunca el texto completo. */
  resumen: string;
  /** Máx. 140 caracteres, recortado de `resumen`. Vive también en el índice
   *  ligero para que la tarjeta pinte texto real sin esperar al shard mensual. */
  snippet: string;
  autores: string[];
  categorias: Categoria[];
  /** Genérico: por ahora solo `informatica` las define (ver CLAUDE.md). Puede estar vacío. */
  subcategorias: string[];
  /** ISO 8601 */
  fecha: string;
  fuente: string;
  url: string;
  doi?: string;
  /** 0-100 */
  score: number;
  licencia?: string;
}

/** Entrada ligera para el índice inicial (sin resumen, para carga rápida). */
export type IndexEntry = Omit<Item, 'resumen' | 'autores'>;

export interface MonthIndex {
  mes: string;
  generadoEn: string;
  total: number;
  items: IndexEntry[];
}
