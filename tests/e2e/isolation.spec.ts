import { expect, test } from '@playwright/test';

import { ADMIN, currentUser, MANAGER, requireCredentials, signIn } from './helpers';

/** Критерии приёмки 4 и 5: изоляция данных и закрытая админка. */
test.describe('Права менеджера', () => {
  test.skip(!requireCredentials(MANAGER), 'не заданы E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD');

  test('журнал общий, «Только мои» — только свои звонки', async ({ page }) => {
    await signIn(page, MANAGER);
    const me = await currentUser(page);
    expect(me).not.toBeNull();

    const mine = await (await page.request.get('/api/calls?preset=30d&limit=50&mine=true')).json();
    const foreign = mine.items.filter(
      (item: { user: { id: string } | null }) => item.user?.id !== me?.id,
    );
    expect(foreign, 'с «Только мои» в выдаче не должно быть чужих звонков').toHaveLength(0);
  });

  test('менеджер не может править звонок коллеги', async ({ page }) => {
    await signIn(page, MANAGER);
    const me = await currentUser(page);

    const all = await (await page.request.get('/api/calls?preset=30d&limit=200')).json();
    const colleagueCall = all.items.find(
      (item: { user: { id: string } | null }) => item.user?.id !== me?.id,
    );
    test.skip(!colleagueCall, 'за 30 дней нет чужих звонков');

    const details = await (await page.request.get(`/api/calls/${colleagueCall.id}`)).json();
    expect(details.canEdit).toBe(false);

    const patch = await page.request.patch(`/api/calls/${colleagueCall.id}`, {
      data: { comment: 'чужой звонок' },
    });
    expect(patch.status()).toBe(404);
  });

  test('менеджер получает 403 на /admin/*, а не пустой экран', async ({ page }) => {
    await signIn(page, MANAGER);

    const response = await page.goto('/admin/users');
    expect(response?.status()).toBe(403);
    await expect(page.getByText('Доступ закрыт')).toBeVisible();
  });

  test('админские API закрыты для менеджера', async ({ page }) => {
    await signIn(page, MANAGER);

    for (const url of [
      '/api/users',
      '/api/audit',
      '/api/analytics',
      '/api/admin/telephony',
      '/api/calls/export',
    ]) {
      const response = await page.request.get(url);
      expect(response.status(), url).toBe(403);
    }

    const create = await page.request.post('/api/users', {
      data: { name: 'Взлом Взломов', email: 'hack@example.test', role: 'ADMIN' },
    });
    expect(create.status()).toBe(403);
  });

  test('в сайдбаре менеджера нет административных разделов', async ({ page }) => {
    await signIn(page, MANAGER);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Пользователи' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Телефония' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Звонки' })).toBeVisible();
  });
});

test.describe('Права администратора', () => {
  test.skip(!requireCredentials(ADMIN), 'не заданы E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD');

  test('админ открывает все разделы администрирования', async ({ page }) => {
    await signIn(page, ADMIN);

    for (const path of ['/admin/users', '/admin/analytics', '/admin/telephony', '/admin/audit']) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
    }
  });
});
