import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const API_TARGET = process.env.VITE_API_TARGET || 'http://127.0.0.1:8787';

// SEO: `index.html` uses `__SITE_URL__` in canonical, Open Graph and JSON-LD tags.
//
// Two build modes:
// 1. Static host (Cloudflare Pages): PUBLIC_URL or CF_PAGES_URL is set at build
//    time. Vite fills the tags and writes robots.txt, sitemap.xml and _redirects
//    (SPA fallback for /r/CODE invites) into dist/. Deploy dist/ as it is.
// 2. Single server (`npm start`): neither variable is set. The tags stay as
//    placeholders and the file is renamed to dist/index.template.html. The
//    server fills `__SITE_URL__` at runtime from PUBLIC_URL and serves
//    robots.txt and sitemap.xml itself.
function siteUrlPlugin(): Plugin {
  const staticSiteUrl = (process.env.PUBLIC_URL || process.env.CF_PAGES_URL || '').replace(/\/+$/, '');
  let isServe = false;
  let rootDir = process.cwd();
  return {
    name: 'trust-nobody-site-url',
    configResolved(config) {
      isServe = config.command === 'serve';
      rootDir = config.root;
    },
    transformIndexHtml(html) {
      if (isServe) {
        const site = (process.env.PUBLIC_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '');
        return html.replaceAll('__SITE_URL__', site);
      }
      if (!staticSiteUrl) return html;
      return html.replaceAll('__SITE_URL__', staticSiteUrl);
    },
    closeBundle() {
      if (isServe) return;
      const dist = path.resolve(rootDir, 'dist');
      const indexFile = path.join(dist, 'index.html');
      if (!fs.existsSync(indexFile)) return;
      if (staticSiteUrl) {
        fs.writeFileSync(
          path.join(dist, 'robots.txt'),
          `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${staticSiteUrl}/sitemap.xml\n`,
        );
        fs.writeFileSync(
          path.join(dist, 'sitemap.xml'),
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${staticSiteUrl}/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`,
        );
        fs.writeFileSync(path.join(dist, '_redirects'), '/* /index.html 200\n');
      } else {
        fs.renameSync(indexFile, path.join(dist, 'index.template.html'));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), siteUrlPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
      '/socket.io': { target: API_TARGET, ws: true, changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
