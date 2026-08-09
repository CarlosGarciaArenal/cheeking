#!/usr/bin/env node
/**
 * scripts/ci-sanity-check.mjs — verificación de cordura tras la ingesta en
 * CI (ver .github/workflows/update.yml).
 *
 * Compara el shard recién generado contra el histórico y contra el propio
 * resumen de la ingesta (.ingest-summary.json, escrito por fetch.mjs) y
 * aborta con código de salida 1 si:
 *   - el total de ítems del mes es menor al 40% de la mediana de los meses
 *     anteriores, o
 *   - más de 2 de las 6 fuentes fallaron.
 *
 * Un mes que no se actualiza es preferible a uno vacío o roto publicado.
 * También escribe el reparto por fuente y por categoría en
 * $GITHUB_STEP_SUMMARY para poder diagnosticar sin abrir logs.
 *
 * Uso: node scripts/ci-sanity-check.mjs YYYY-MM
 */

import { readFile, readdir, appendFile } from 'node:fs/promises';
import path from 'node:path';

const MIN_RATIO_VS_MEDIAN = 0.4;
const MAX_FAILED_SOURCES = 2;

const month = process.argv[2];
if (!month || !/^\d{4}-\d{2}$/.test(month)) {
  console.error('Uso: node scripts/ci-sanity-check.mjs YYYY-MM');
  process.exit(2);
}

const ROOT = process.cwd();
const ITEMS_DIR = path.join(ROOT, 'src', 'data', 'items');
const SUMMARY_PATH = path.join(ROOT, '.ingest-summary.json');

function median(nums) {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function main() {
  const shardPath = path.join(ITEMS_DIR, `${month}.json`);
  let shard;
  try {
    shard = JSON.parse(await readFile(shardPath, 'utf8'));
  } catch (err) {
    console.error(`✗ No se pudo leer ${shardPath}: ${err.message}`);
    process.exit(1);
  }

  let summary;
  try {
    const raw = JSON.parse(await readFile(SUMMARY_PATH, 'utf8'));
    summary = raw.meses.find((m) => m.mes === month);
  } catch (err) {
    console.error(`✗ No se pudo leer ${SUMMARY_PATH}: ${err.message}`);
    process.exit(1);
  }
  if (!summary) {
    console.error(`✗ ${SUMMARY_PATH} no tiene resumen para ${month}`);
    process.exit(1);
  }

  const files = (await readdir(ITEMS_DIR)).filter((f) => /^\d{4}-\d{2}\.json$/.test(f) && f !== `${month}.json`);
  const historicalTotals = [];
  for (const f of files) {
    const data = JSON.parse(await readFile(path.join(ITEMS_DIR, f), 'utf8'));
    historicalTotals.push(data.total);
  }
  const med = median(historicalTotals);
  const threshold = med != null ? med * MIN_RATIO_VS_MEDIAN : null;

  const failedSources = summary.fuentes.filter((f) => !f.ok);

  // --- Resumen para $GITHUB_STEP_SUMMARY -----------------------------------
  const lines = [];
  lines.push(`## Ingesta ${month}`);
  lines.push('');
  lines.push(
    `**Total**: ${shard.total} ítems — ${summary.crudos} crudos → ${summary.dedupeados} tras deduplicar → ${summary.final} finales.` +
      (med != null ? ` Mediana histórica: ${med} (mínimo aceptado: ${threshold.toFixed(0)}).` : ' Sin histórico previo para comparar.')
  );
  lines.push('');
  lines.push('### Por fuente');
  lines.push('| Fuente | Estado | Ítems | Detalle |');
  lines.push('|---|---|---|---|');
  for (const f of summary.fuentes) {
    lines.push(`| ${f.fuente} | ${f.ok ? '✅ OK' : '❌ FALLO'} | ${f.normalizados} | ${f.error ?? ''} |`);
  }
  lines.push('');
  lines.push('### Por categoría');
  lines.push('| Categoría | Ítems |');
  lines.push('|---|---|');
  for (const [cat, n] of Object.entries(summary.porCategoria)) {
    lines.push(`| ${cat} | ${n} |`);
  }
  lines.push('');

  const markdown = lines.join('\n') + '\n';
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
  }

  // --- Verificación de cordura ----------------------------------------------
  const problems = [];
  if (threshold != null && shard.total < threshold) {
    problems.push(
      `Solo ${shard.total} ítems, por debajo del ${MIN_RATIO_VS_MEDIAN * 100}% de la mediana histórica ` +
        `(${threshold.toFixed(0)} de una mediana de ${med} sobre ${historicalTotals.length} mes(es) previos).`
    );
  }
  if (failedSources.length > MAX_FAILED_SOURCES) {
    problems.push(
      `${failedSources.length} de ${summary.fuentes.length} fuentes fallaron (máximo aceptado ${MAX_FAILED_SOURCES}): ` +
        failedSources.map((f) => f.fuente).join(', ') + '.'
    );
  }

  if (problems.length > 0) {
    console.error('✗ Verificación de cordura fallida:');
    for (const p of problems) console.error(`  - ${p}`);
    console.error('\nNo se commitea: prefiero un mes sin actualizar a uno vacío o roto publicado.');
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n### ❌ Verificación de cordura fallida\n\n${problems.map((p) => `- ${p}`).join('\n')}\n`);
    }
    process.exit(1);
  }

  console.log('✓ Verificación de cordura superada.');
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, '\n### ✅ Verificación de cordura superada\n');
  }
}

main().catch((err) => {
  console.error('Fallo inesperado en la verificación de cordura:', err);
  process.exit(1);
});
