// @ts-check
import { defineConfig } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  output: 'static',
  // Sitio de proyecto en GitHub Pages: se sirve en /cheeking/, no en la raíz.
  // TODO: sustituye TU-USUARIO por tu usuario/organización real de GitHub
  // antes del deploy — sin esto el sitemap y las og:url quedan mal, aunque
  // el sitio funciona igual porque `base` ya está bien puesto.
  site: 'https://TU-USUARIO.github.io',
  base: '/cheeking/',
  vite: {
    plugins: [tailwindcss()]
  }
});