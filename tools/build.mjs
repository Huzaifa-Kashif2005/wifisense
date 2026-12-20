// Builds the single self-contained page: wifisense.html. Nothing is loaded from the network at run time.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

mkdirSync('build', { recursive: true });
execFileSync(process.execPath, ['node_modules/@tailwindcss/cli/dist/index.mjs', '-i', 'src/style.css', '-o', 'build/style.css'], { stdio: 'inherit' });
const js = (await build({ entryPoints: ['src/main.ts'], bundle: true, format: 'iife', target: 'es2022', charset: 'utf8', write: false, minify: true, legalComments: 'inline' })).outputFiles[0].text;
const font = readFileSync('node_modules/@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2').toString('base64');

const face = `@font-face{font-family:"Archivo Variable";font-weight:100 900;font-stretch:62% 125%;font-display:swap;src:url(data:font/woff2;base64,${font}) format("woff2")}`;
const page = readFileSync('src/index.html', 'utf8')
  .replace('<!--STYLES-->', () => `<style>\n${readFileSync('build/style.css', 'utf8')}\n${face}\n</style>`)
  .replace('<!--SCRIPT-->', () => `<script>\n${js.replaceAll('</script', '<\\/script')}</script>`);
writeFileSync('wifisense.html', page);
console.log(`wifisense.html  ${(page.length / 1024).toFixed(0)} KB`);
