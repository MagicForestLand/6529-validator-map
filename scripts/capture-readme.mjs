import { chromium } from '@playwright/test';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await page.goto('http://127.0.0.1:4173', { waitUntil: 'networkidle' });
await page.getByRole('heading', { name: 'The magic of network.' })
  .evaluate(element => { element.textContent = 'Everyone is welcome to the decentralized party ⌐◨-◨'; });
await page.locator('.validator-network-map').screenshot({ path: 'docs/readme-assets/hero.png' });
await page.getByRole('heading', { name: 'Everyone is welcome to the decentralized party ⌐◨-◨' })
  .evaluate(element => { element.textContent = 'The magic of network.'; });

for (const [label, file] of [['Validators','validators'],['TDH','tdh'],['Participation','participation'],['Signing','signing']]) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.locator('.network-map-panel').screenshot({ path: `docs/readme-assets/${file}.png` });
}
await browser.close();
