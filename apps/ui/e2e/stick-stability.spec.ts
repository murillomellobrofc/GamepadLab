import { readFile, stat } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

async function startDemo(page: Page) {
  await page.goto('/');
  await page.getByTestId('empty-demo').click();
  await expect(page.getByTestId('controller-item')).toHaveCount(1);
}

/** Runs the three steps on the demo left stick (it moves on its own). */
async function measureLeft(page: Page) {
  await page.getByRole('radio', { name: 'Left stick' }).click();
  await page.getByTestId('stability-start').click();
  await expect(page.getByRole('heading', { name: 'Let go of the left stick' })).toBeVisible();
  // The 10 s only start once the stick is still, with a visible countdown.
  await expect(page.getByText(/Measuring… \d+ s left/)).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Time at rest' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Push the left stick slowly to the edge and back' }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByText('At the edge. Now come back slowly to the centre.').first(),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Push the left stick to the edge and hold it' }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Holding… \d s left/)).toBeVisible();
  const result = page.getByTestId('stability-result');
  await expect(result).toBeVisible({ timeout: 20_000 });
  return result;
}

test('stick stability flags the shaky demo left stick', async ({ page }) => {
  test.setTimeout(150_000);
  await startDemo(page);
  await page.getByRole('radio', { name: 'Stability' }).click();
  // Not the polling jitter, and the demo is read like HID: no low-precision warning.
  await expect(page.getByText('This is not polling jitter')).toBeVisible();
  await expect(page.getByTestId('stability-precision')).toContainText('Direct reading (HID)');

  const result = await measureLeft(page);
  await expect(result).toContainText('Left stick: Unstable');
  await expect(result).toContainText('one report every 4 ms (HID)');
  const card = page.getByTestId('stability-card-left');
  await expect(card).toHaveAttribute('data-grade', 'unstable');
  await expect(card).toContainText('fast back-and-forth movement(s) in the slow sweep');
  await expect(card).toContainText('Held at the edge, the value varies by');
  await expect(card.getByTestId('stability-chart').getByRole('img')).toHaveCount(3);
  await expect(card.getByRole('rowheader', { name: 'Edge: shaking' })).toBeVisible();

  await page.getByTestId('save-history').click();
  await expect(page.getByText('Session saved to history')).toBeVisible();

  // A second measurement on the same backend is compared with the first.
  await page.getByRole('button', { name: 'Test again' }).click();
  await measureLeft(page);
  await expect(page.getByTestId('stability-previous')).toContainText('(same backend)');
  await expect(card.getByRole('columnheader', { name: /Previous/ })).toBeVisible();
  await expect(card).toContainText('Before: Unstable → now: Unstable');

  // History and the three report formats.
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('history-table')).toContainText('Stick stability');
  await page.getByRole('checkbox', { name: /Select session/ }).check();
  for (const [label, ext] of [
    ['JSON data', 'json'],
    ['PNG image', 'png'],
    ['PDF document', 'pdf'],
  ] as const) {
    await page.getByTestId('history-report').click();
    await page.getByRole('radio', { name: label }).click();
    const download = page.waitForEvent('download');
    await page.getByTestId('report-generate').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${ext}$`));
    const path = await file.path();
    if (ext === 'json') {
      const json = JSON.parse(await readFile(path, 'utf8'));
      const session = json.sessions[0];
      expect(session.kind).toBe('stickStability');
      expect(session.payload.backend).toBe('demo');
      expect(session.payload.sticks.left.report.before.grade).toBe('unstable');
      expect(session.payload.sticks.left.chart.rest.length).toBeGreaterThan(100);
    } else {
      expect((await stat(path)).size).toBeGreaterThan(10_000);
    }
  }
});

test('every step can be skipped from the keyboard', async ({ page }) => {
  await startDemo(page);
  await page.getByRole('radio', { name: 'Stability' }).click();
  await page.getByRole('radio', { name: 'Right stick' }).click();
  await page.getByTestId('stability-start').focus();
  await page.keyboard.press('Enter');
  for (const step of [
    'Let go of',
    'Push the right stick slowly',
    'Push the right stick to the edge',
  ]) {
    await expect(page.getByRole('heading', { name: new RegExp(step) })).toBeVisible();
    await page.getByRole('button', { name: 'Skip this step' }).focus();
    await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('stability-result')).toContainText('every step was skipped');
  // Esc cancels a running test.
  await page.getByRole('button', { name: 'Test again' }).click();
  await page.getByTestId('stability-start').click();
  await expect(page.getByRole('heading', { name: 'Let go of the right stick' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('stability-start')).toBeVisible();
});
