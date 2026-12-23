import { test, expect } from '@playwright/test';
for (const width of [1280, 390])
  test(`project, target, approval and assessment flow at ${width}px`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await context.addCookies([
      {
        name: 'parakh_session',
        value: 'A'.repeat(43),
        domain: '127.0.0.1',
        path: '/',
        httpOnly: true,
        sameSite: 'Strict',
      },
    ]);
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Projects', exact: true }),
    ).toBeVisible();
    await page
      .getByLabel('Project name', { exact: true })
      .fill(`Project ${width}`);
    await page
      .getByRole('button', { name: 'Create project', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: `Project ${width}`, exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'New target', exact: true }).click();
    await page
      .getByLabel('Target name', { exact: true })
      .fill(`Target ${width}`);
    await page
      .getByLabel('Host (no scheme or port)', { exact: true })
      .fill('staging.example.test');
    await page
      .getByRole('button', { name: 'Save target', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: `Target ${width}`, exact: true }),
    ).toBeVisible();
    await page
      .getByLabel('Permission evidence reference', { exact: true })
      .fill('evidence://permissions/browser-test');
    const future = new Date(Date.now() + 86400000);
    const expiry = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}T12:00`;
    await page
      .getByLabel('Expires at (local time, within 90 days)', { exact: true })
      .fill(expiry);
    await page
      .getByRole('button', { name: 'Approve this scope', exact: true })
      .click();
    await expect(
      page.getByText('Scope approved', { exact: true }),
    ).toBeVisible();
    await page
      .getByLabel('Assessment name', { exact: true })
      .fill(`Assessment ${width}`);
    await page
      .getByRole('combobox', { name: 'Target', exact: true })
      .selectOption({ label: `Target ${width}` });
    await page
      .getByRole('button', { name: 'Create assessment draft', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: `Assessment ${width}`, exact: true }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Cancel draft', exact: true })
      .click();
    await expect(page.getByText('cancelled', { exact: true })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
