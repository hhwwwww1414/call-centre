import { formatPhone } from '@/lib/phone';

type IdentitySource = {
  name: string | null;
  company: string | null;
  phoneE164: string;
  marketplace?: { profileName?: string | null; removedAt?: string | null } | null;
};

/**
 * Как назвать клиента. Первым — никнейм с площадки (название профиля, его
 * видят покупатели), под ним — ФИО из CRM, если оно другое. Без площадки —
 * имя из CRM, компания или номер.
 */
export function contactIdentity(contact: IdentitySource) {
  const account =
    contact.marketplace && !contact.marketplace.removedAt ? contact.marketplace : null;
  const nickname = account?.profileName?.trim() || null;
  const fullName = contact.name?.trim() || null;
  const fio =
    nickname && fullName && fullName.toLowerCase() !== nickname.toLowerCase() ? fullName : null;
  return {
    primary: nickname || fullName || contact.company?.trim() || formatPhone(contact.phoneE164),
    fio,
    nickname,
    hasName: Boolean(nickname || fullName || contact.company),
  };
}
