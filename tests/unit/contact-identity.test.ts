import { describe, expect, it } from 'vitest';

import { contactIdentity } from '@/components/contacts/contact-identity';

const base = { name: null, company: null, phoneE164: '+79991234567', marketplace: null };

describe('как назвать клиента', () => {
  it('никнейм с площадки первым, ФИО — вторым, если отличается', () => {
    const who = contactIdentity({
      ...base,
      name: 'Иванов Иван',
      marketplace: { profileName: 'BLACKMARKET', removedAt: null },
    });
    expect(who.primary).toBe('BLACKMARKET');
    expect(who.fio).toBe('Иванов Иван');
  });

  it('ФИО не дублируется, если совпадает с никнеймом', () => {
    const who = contactIdentity({
      ...base,
      name: 'Gagarin Auto',
      marketplace: { profileName: 'gagarin auto', removedAt: null },
    });
    expect(who.fio).toBeNull();
  });

  it('без площадки — имя, компания или номер', () => {
    expect(contactIdentity({ ...base, name: 'Пётр' }).primary).toBe('Пётр');
    expect(contactIdentity({ ...base, company: 'ООО Авто' }).primary).toBe('ООО Авто');
    const anon = contactIdentity(base);
    expect(anon.primary).toBe('+7 (999) 123-45-67');
    expect(anon.hasName).toBe(false);
  });

  it('удалённый с площадки не показывает старый никнейм', () => {
    const who = contactIdentity({
      ...base,
      name: 'Иван',
      marketplace: { profileName: 'OLDNICK', removedAt: '2026-10-01T00:00:00Z' },
    });
    expect(who.primary).toBe('Иван');
  });
});
