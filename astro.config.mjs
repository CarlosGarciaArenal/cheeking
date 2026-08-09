// @ts-check
import { defineConfig } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  output: 'static',
  // Sitio de proyecto en GitHub Pages: se sirve en /cheeking/, no en la raíz.
  // antes del deploy — sin esto el sitemap y las og:url quedan mal, aunque
  // el sitio funciona igual porque `base` ya está bien puesto.
  site: 'https://CarlosGarciaArenal.github.io/cheeking/',
  base: '/cheeking/',
  vite: {
    plugins: [tailwindcss()]
  }
});