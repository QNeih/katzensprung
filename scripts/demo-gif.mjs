// Records docs/demo.gif: the README's demo of the app's core loop, with live data from the worker.
// Starts the dev server, opens the app in the installed Chrome at phone size, adds two stops,
// shows their departures, plans a trip, and encodes the frames as a GIF.
// Rerun after a visible UI change: `npm run demo-gif` (DEMO_FRAMES=1 also writes sample frames to docs/frames/).
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import gifenc from 'gifenc';
import { PNG } from 'pngjs';
import { writeFileSync, mkdirSync } from 'node:fs';

const { GIFEncoder, quantize, applyPalette } = gifenc;
const FRAME_MS = 120;

const server = await createServer({ server: { port: 5198, strictPort: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 360, height: 720 }, deviceScaleFactor: 1, timezoneId: 'Europe/Berlin', locale: 'de-DE', serviceWorkers: 'block' });
const page = await context.newPage();
await page.goto(server.resolvedUrls.local[0]);

const frames = [];
async function hold(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    frames.push(PNG.sync.read(await page.screenshot()));
    await new Promise((r) => setTimeout(r, FRAME_MS));
  }
}

/** Types a stop name into the visible search and picks the first hit. */
async function addStop(name) {
  const input = page.getByRole('textbox').first();
  await input.click();
  await input.pressSequentially(name, { delay: 90 });
  const hit = page.locator('.results button').first();
  await hit.waitFor();
  await hold(500);
  await hit.click();
}

await hold(600);
await addStop('Neumarkt');
await page.locator('.card, [class*=dep]').first().waitFor({ timeout: 15000 }).catch(() => {});
await hold(2500);
await page.getByRole('button', { name: 'Sprung' }).click();
await hold(800);
await page.getByPlaceholder('Ziel-Haltestelle').click();
await page.getByPlaceholder('Ziel-Haltestelle').pressSequentially('Dom/Hbf', { delay: 90 });
await page.locator('.results button').first().waitFor();
await hold(500);
await page.locator('.results button').first().click();
await hold(4000);

await browser.close();
await server.close();

const { width, height } = frames[0];
const gif = GIFEncoder();
for (const f of frames) {
  const palette = quantize(f.data, 128);
  gif.writeFrame(applyPalette(f.data, palette), width, height, { palette, delay: FRAME_MS });
}
gif.finish();
mkdirSync('docs', { recursive: true });
writeFileSync('docs/demo.gif', gif.bytes());
if (process.env.DEMO_FRAMES) {
  mkdirSync('docs/frames', { recursive: true });
  frames.forEach((f, i) => i % 10 === 0 && writeFileSync(`docs/frames/${i}.png`, PNG.sync.write(f)));
}
console.log(`docs/demo.gif: ${frames.length} frames, ${(gif.bytes().length / 1024).toFixed(0)} KB`);
