import { test, expect, type Page } from '@playwright/test';

const figure = (page: Page) => page.locator('.orbit-readout strong');

/** WCAG contrast of every visible text node against its nearest opaque background. */
async function lowContrast(page: Page) {
  return page.evaluate(() => {
    const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
    const luminance = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
    return [...document.querySelectorAll<HTMLElement>('body *')].flatMap(element => {
      const style = getComputedStyle(element);
      if (!element.getClientRects().length || !(element instanceof HTMLElement) || ![...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) return [];
      let parent: HTMLElement | null = element, background: number[] = [];
      while (parent) { background = rgb(getComputedStyle(parent).backgroundColor); if (background.length === 3 || background[3] > .99) break; parent = parent.parentElement; }
      const a = luminance(rgb(style.color)), b = luminance(background), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      const size = parseFloat(style.fontSize), required = size >= 24 || size >= 18.66 && Number(style.fontWeight) >= 700 ? 3 : 4.5;
      return ratio < required ? [{ text: element.textContent?.trim().slice(0, 60), ratio }] : [];
    });
  });
}

test('landing explains the idea without loading the map, then opens the planner and returns', async ({ page }, info) => {
  const external: string[] = [];
  page.on('request', request => { if (!request.url().startsWith('http://127.0.0.1')) external.push(request.url()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Go nowhere. Precisely.');
  await expect(page.locator('.leaflet-container')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /returns to zero at the end of every lap/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(external).toEqual([]);
  await page.screenshot({ path: `review/landing-${info.project.name}.png`, fullPage: true });
  await page.route('**/tile.openstreetmap.org/**', route => route.abort());
  await page.getByRole('link', { name: 'Draw your circle' }).last().click();
  await expect(page).toHaveURL(/\/plan\/$/);
  await expect(page.getByRole('button', { name: 'Generate loop', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Great Circle home' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Go nowhere. Precisely.');
});

test('landing text meets contrast in both themes and every palette', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  for (const theme of ['light', 'dark']) {
    const toggle = page.getByRole('button', { name: 'Dark mode', exact: true });
    if (await toggle.getAttribute('aria-pressed') !== String(theme === 'dark')) await toggle.click();
    for (const palette of ['standard', 'red-green', 'blue-yellow', 'high-contrast']) {
      await page.getByRole('button', { name: 'Accessibility', exact: true }).click();
      await page.locator(`input[value="${palette}"]`).check();
      await page.keyboard.press('Escape');
      await expect(page.locator('html')).toHaveAttribute('data-palette', palette);
      expect(await lowContrast(page), `${theme} ${palette}`).toEqual([]);
    }
  }
});

test('lap demo moves, comes back to zero, and holds still under reduced motion', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  const start = await figure(page).textContent();
  await page.clock.runFor(2500);
  expect(await figure(page).textContent()).not.toBe(start);
  // Run to just after a lap boundary: the distance from the start is back near zero.
  await page.clock.runFor(6800);
  await expect(page.locator('.orbit-readout em')).toContainText('Back where you started.');
  expect(Number((await figure(page).textContent())!.replace('km', ''))).toBeLessThan(0.3);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  const still = await figure(page).textContent();
  await page.clock.runFor(3000);
  expect(await figure(page).textContent()).toBe(still);
});

test('landing fits narrow, phone and wide viewports without horizontal overflow', async ({ page }) => {
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Draw your circle' }).last()).toBeVisible();
    const widest = await page.evaluate(() => Math.max(...[...document.querySelectorAll<HTMLElement>('.landing *')].map(element => element.getBoundingClientRect().right)));
    expect(widest, `${width}x${height}`).toBeLessThanOrEqual(width + 1);
    const call = page.locator('.hero .cta');
    await expect(call).toBeInViewport();
  }
});
