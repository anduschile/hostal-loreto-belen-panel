// Run locally with LB_CAL03_PLAYWRIGHT_PATH pointing to an existing Playwright package.
// Screenshots are fixtures rendered by the actual calendar components, never production data.
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.LB_CAL03_PLAYWRIGHT_PATH || 'playwright');
const { build } = require('esbuild');
const postcss = require('postcss');
const tailwind = require('@tailwindcss/postcss');
const out = resolve('docs/lb-cal-03/evidencia');
// Freeze the approved comparison baseline so committing this fix does not change "before".
const baseline = '7f87f68f1eb872f35cb39d69eb8b1454299d9dbb';
const temp = await mkdtemp(join(tmpdir(), 'lb-cal-03-'));
const failures = [], checks = [];
let browser, server;
try {
  await mkdir(out, { recursive: true });
  for (const before of [true, false]) {
    await build({
      entryPoints: ['tests/visual/lb-cal-03.tsx'], bundle: true, jsx: 'automatic', platform: 'browser',
      outfile: join(temp, before ? 'before.js' : 'after.js'), define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'isolate-calendar', setup(b) {
        // Data types are erased; the view's only runtime data-module import is this constant.
        b.onResolve({ filter: /^@\/lib\/data\/calendar$/ }, () => ({ path: 'calendar-data', namespace: 'fixture' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const EXTERNAL_ROOM_ID = 99999;' }));
        if (before) b.onLoad({ filter: /(?:ReservationBlock\.tsx|tooltipFacts\.ts)$/ }, args => ({
          contents: execFileSync('git', ['show', `${baseline}:${args.path.slice(process.cwd().length + 1)}`], { encoding: 'utf8' }),
          loader: args.path.endsWith('tsx') ? 'tsx' : 'ts', resolveDir: args.path.slice(0, args.path.lastIndexOf('/')),
        }));
      } }],
    });
  }
  const css = await postcss([tailwind()]).process(await readFile('src/app/globals.css', 'utf8'), { from: resolve('src/app/globals.css') });
  await writeFile(join(temp, 'style.css'), css.css);
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (['/before.js', '/after.js', '/style.css'].includes(path)) {
      res.setHeader('content-type', path.endsWith('css') ? 'text/css' : 'text/javascript');
      res.end(await readFile(join(temp, path.slice(1))));
    } else {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      const before = new URL(req.url, 'http://localhost').searchParams.get('before') === '1';
      res.end(`<html lang="es"><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/${before ? 'before' : 'after'}.js"></script></html>`);
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', err => failures.push(err.message));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  const check = (name, value) => { assert.ok(value, name); checks.push(name); };
  for (const mode of ['day', 'week', 'month']) {
    for (const before of mode === 'week' ? [true, false] : [false]) {
      await page.goto(`${origin}/?mode=${mode}&before=${before ? 1 : 0}`);
      const guest = page.getByText('Persona Ficticia Cinco', { exact: true }).first();
      await guest.hover();
      const tooltip = page.getByTestId('reservation-tooltip');
      check(`${mode}/${before ? 'before' : 'after'} respeta retardo`, !(await tooltip.isVisible()));
      await tooltip.waitFor({ state: 'visible' });
      check(`${mode}/${before ? 'before' : 'after'} titular`, (await tooltip.innerText()).includes('Persona Ficticia Cinco'));
      check(`${mode}/${before ? 'before' : 'after'} ocupación`, (await tooltip.innerText()).includes('4 adultos · 0 niños'));
      if (before) check('before nombres ausentes', !(await tooltip.innerText()).includes('Persona Ficticia Dos'));
      else for (const name of ['Persona Ficticia Dos', 'Persona Ficticia Tres', 'Acompañante Pendiente Tres Ficticio']) check(`${mode} ${name}`, (await tooltip.innerText()).includes(name));
      if (mode !== 'day') check(`${mode} +3`, (await guest.locator('xpath=ancestor::div[contains(@class,"group")][1]').innerText()).includes('+3'));
      const box = await tooltip.boundingBox();
      check(`${mode} tooltip dentro de ventana`, box.x >= 0 && box.y >= 0 && box.x + box.width <= 1440 && box.y + box.height <= 900);
      await page.screenshot({ path: join(out, `${mode}-${before ? 'antes' : 'despues'}.png`) });
      await page.mouse.down();
      await tooltip.waitFor({ state: 'hidden' });
      await page.mouse.up();
      check(`${mode} pulsación oculta tooltip`, true);
      await page.mouse.move(5, 5);
      await guest.hover();
      await tooltip.waitFor({ state: 'visible' });
      await page.mouse.move(5, 5);
      await tooltip.waitFor({ state: 'hidden' });
      check(`${mode} oculta al salir`, true);
    }
  }
  for (const scenario of ['empty', 'partial', 'long', 'external']) {
    await page.goto(`${origin}/?mode=week&scenario=${scenario}`);
    await page.getByText('Persona Ficticia Cinco', { exact: true }).first().hover();
    const tooltip = page.getByTestId('reservation-tooltip');
    await tooltip.waitFor({ state: 'visible' });
    const text = await tooltip.innerText();
    if (scenario === 'empty') check('sin nombres honestamente', text.includes('Sin nombres de acompañantes registrados'));
    if (scenario === 'partial') check('nómina parcial honesta', text.includes('Nombre Registrado Ficticio') && text.includes('1 acompañante sin nombre registrado'));
    if (scenario === 'long') {
      check('nombre largo completo', text.includes('ocupa varias líneas sin recortes'));
      check('HTML escapado', text.includes('<script>') && await page.evaluate(() => window.INJECTED) === undefined);
      check('documento privado ausente', !(await page.locator('body').innerText()).includes('PRIVATE-DOCUMENT'));
    }
    if (scenario === 'external') check('derivación usa mismo tooltip', text.includes('Persona Ficticia Dos'));
    await page.screenshot({ path: join(out, `${scenario}.png`) });
  }
  check('sin errores de navegador', failures.length === 0);
  await writeFile(join(out, 'resultado.json'), JSON.stringify({ base: baseline, environment: 'local fixture; no backend', checks, failures }, null, 2) + '\n');
  console.log(`${checks.length} comprobaciones visuales aprobadas; ${out}`);
} finally {
  await browser?.close();
  if (server) await new Promise(done => server.close(done));
  await rm(temp, { recursive: true, force: true });
}
