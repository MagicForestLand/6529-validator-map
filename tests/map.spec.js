import { test, expect } from '@playwright/test';

test('serves the standalone Pages demo as an explicit historical snapshot', async ({ page }) => {
  await page.goto('/dist/pages/index.html');
  await expect(page).toHaveTitle('6529 Validator Map · Public Demo');
  await expect(page.getByText('Public demo snapshot', { exact: true })).toBeVisible();
  await expect(page.getByText('9 Dec 2026', { exact: true })).toBeVisible();
  await expect(page.locator('.demo-bar')).toContainText('not live');
  const heading = page.getByRole('heading', {
    name: 'Everyone is welcome to the decentralized party ⌐◨-◨'
  });
  await expect(heading).toBeVisible();
  const lineHeight = await heading.evaluate(element =>
    Number.parseFloat(getComputedStyle(element).lineHeight));
  const headingBox = await heading.boundingBox();
  expect(headingBox.height).toBeLessThan(lineHeight * 1.25);
  await expect(page.getByRole('link', { name: 'View source' })).toHaveAttribute(
    'href', 'https://github.com/MagicForestLand/6529-validator-map');
  await expect(page.getByRole('link', { name: 'Live integration' })).toHaveAttribute(
    'href', 'https://6529.magicforest.land/#map');
});

test('development server blocks encoded parent-directory traversal', async ({ request }) => {
  const response = await request.get('/%2e%2e%2fpackage.json');
  expect(response.status()).toBe(403);
});

test('renders all four modes and interactive controls', async ({ page }) => {
  const errors = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByText('6529 NETWORK · LIVE GLOBAL MAP')).toBeVisible();
  await expect(page.getByRole('heading', {
    name: 'The magic of network.'
  })).toBeVisible();
  await expect(page.locator('.network-map-cell.network-map-active').first()).toBeVisible();
  await expect(page.getByText('398', { exact: true }).first()).toBeVisible();
  const activeCells = page.locator('.network-map-cell.network-map-active');
  const rightmostIndex = await activeCells.evaluateAll(nodes => nodes
    .map((node, index) => ({ index, x: node.getBoundingClientRect().x }))
    .sort((left, right) => right.x - left.x)[0].index);
  const rightmost = activeCells.nth(rightmostIndex);
  await rightmost.hover();
  const [cellBox, tooltipGeometry, panelBox] = await Promise.all([
    rightmost.boundingBox(),
    page.locator('.network-map-tooltip').evaluate(element => ({
      ...element.getBoundingClientRect().toJSON(),
      arrow: Number.parseFloat(getComputedStyle(element, '::after').left),
    })),
    page.locator('.network-map-panel').boundingBox(),
  ]);
  expect(tooltipGeometry.right).toBeLessThanOrEqual(panelBox.x + panelBox.width);
  expect(Math.abs(tooltipGeometry.x + tooltipGeometry.arrow -
    (cellBox.x + cellBox.width / 2))).toBeLessThan(8);
  for (const mode of ['TDH', 'Participation', 'Signing', 'Validators']) {
    await page.getByRole('button', { name: mode, exact: true }).click();
    await expect(page.getByRole('button', { name: mode, exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByRole('button', { name: 'Reset map zoom' })).not.toHaveText('1×');
  await page.getByRole('button', { name: 'Reset map zoom' }).click();
  await expect(page.getByRole('button', { name: 'Reset map zoom' })).toHaveText('1×');
  expect(errors).toEqual([]);
});

test('supports two isolated instances', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const { createValidatorMap } = await import('/src/validator-map.js');
    const data = await fetch('/fixtures/network-map.example.json').then(r => r.json());
    const second = document.body.appendChild(document.createElement('div'));
    createValidatorMap(second, {
      data,
      maxAgeMs: Infinity,
      validatorLabel: 'Community node',
      heading: 'Where the network says it is.',
      kicker: '6529 NETWORK · SELF-REPORTED GEOGRAPHY'
    });
  });
  await expect(page.locator('.validator-network-map')).toHaveCount(2);
  await expect(page.locator('.validator-network-map').nth(1).getByText('Community node')).toBeVisible();
  await expect(page.locator('.validator-network-map').nth(1).getByRole('heading', {
    name: 'Where the network says it is.'
  })).toBeVisible();
  await expect(page.locator('.validator-network-map').nth(1)
    .getByText('6529 NETWORK · SELF-REPORTED GEOGRAPHY')).toBeVisible();
  const ids = await page.locator('[id]').evaluateAll(nodes => nodes.map(node => node.id));
  expect(new Set(ids).size).toBe(ids.length);
});
