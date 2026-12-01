import { Role } from '@prisma/client';

/**
 * Чистые правила видимости данных — без Auth.js и без обращений к БД.
 * Вынесены отдельно, чтобы политику доступа можно было покрыть тестами,
 * не поднимая всю обвязку сессий.
 */

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  role: Role;
  mustChangePassword: boolean;
  theme: string;
  timezone: string;
  extension: string | null;
  soundNotifications: boolean;
};

/** Админ и супервайзер видят чужие звонки, менеджер — только свои. */
export function canSeeAllCalls(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPERVISOR;
}

export function isAdmin(role: Role): boolean {
  return role === Role.ADMIN;
}

/** Повторная расшифровка грузит единственный воркер — только руководству. */
export function canRetryTranscription(role: Role): boolean {
  return role === Role.ADMIN || role === Role.SUPERVISOR;
}

/**
 * Фильтр изоляции данных. Возвращает часть where-условия Prisma:
 * менеджеру подмешивается жёсткий userId, а всё, что пришло с клиента,
 * игнорируется (ТЗ 3.2).
 */
export function callScopeFilter(user: SessionUser, requestedUserId?: string | null) {
  if (!canSeeAllCalls(user.role)) {
    return { userId: user.id };
  }
  return requestedUserFilter(requestedUserId);
}

/**
 * Фильтр для просмотра: журнал, карточка, запись и расшифровка звонка.
 * Звонки коллег видят все роли, чтобы менеджеры учились друг у друга.
 * Править звонок по-прежнему можно только в пределах callScopeFilter.
 */
export function callReadScopeFilter(_user: SessionUser, requestedUserId?: string | null) {
  return requestedUserFilter(requestedUserId);
}

/** Может ли пользователь править звонок (исход, итог, комментарий, теги). */
export function canEditCall(user: SessionUser, callUserId: string | null): boolean {
  return canSeeAllCalls(user.role) || callUserId === user.id;
}

function requestedUserFilter(requestedUserId?: string | null) {
  if (requestedUserId === 'unassigned') return { userId: null };
  if (requestedUserId) return { userId: requestedUserId };
  return {};
}
