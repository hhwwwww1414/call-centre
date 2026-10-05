'use client';

import type { Role } from '@prisma/client';
import { Ban, Plus, Users } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';

import { DirectionIcon } from '@/components/calls/call-presentation';
import { ContactCreateDialog } from '@/components/contacts/contact-create-dialog';
import {
  clearListPosition,
  readListPosition,
  restoreScroll,
  saveListPosition,
} from '@/components/contacts/list-position';
import { contactIdentity } from '@/components/contacts/contact-identity';
import {
  AccessBadge,
  isOnline,
  moderationNameClass,
  OnlineDot,
  PROFILE_TYPE_LABEL,
  SEGMENT_LABEL,
} from '@/components/contacts/marketplace-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/field';
import { Avatar, EmptyState, Switch, TableSkeleton } from '@/components/ui/misc';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useContacts, useDebounced, useTaskAssignees } from '@/lib/client/hooks';
import type { ContactRow } from '@/lib/client/types';
import { ru } from '@/lib/i18n/ru';
import { formatPhone } from '@/lib/phone';
import { formatRelative } from '@/lib/time';
import { cn, pluralWithCount } from '@/lib/utils';

const ALL_OWNERS = '__all__';
const ALL_SEGMENTS = '__all__';

export function ContactsScreen({ role }: { timezone: string; role: Role }) {
  const canAssign = role === 'ADMIN' || role === 'SUPERVISOR';
  const router = useRouter();
  const query = useSearchParams();
  // Фильтры живут в адресе: «Назад» из карточки клиента возвращает тот же список
  const [search, setSearch] = React.useState(query.get('q') ?? '');
  const [onlyBlocked, setOnlyBlocked] = React.useState(query.get('blocked') === '1');
  const [owner, setOwner] = React.useState(query.get('owner') ?? ALL_OWNERS);
  const [segment, setSegment] = React.useState(query.get('segment') ?? ALL_SEGMENTS);
  const debounced = useDebounced(search);
  const assignees = useTaskAssignees(canAssign);
  const [createOpen, setCreateOpen] = React.useState(false);

  const params = React.useMemo(
    () => ({
      search: debounced.trim() || undefined,
      onlyBlocked: onlyBlocked || undefined,
      owner: owner === ALL_OWNERS ? undefined : owner,
      segment: segment === ALL_SEGMENTS ? undefined : segment,
      limit: 50,
    }),
    [debounced, onlyBlocked, owner, segment],
  );

  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useContacts(params);

  const contacts = data?.pages.flatMap((page) => page.items) ?? [];

  const listUrl = React.useMemo(() => {
    const next = new URLSearchParams();
    if (debounced.trim()) next.set('q', debounced.trim());
    if (onlyBlocked) next.set('blocked', '1');
    if (owner !== ALL_OWNERS) next.set('owner', owner);
    if (segment !== ALL_SEGMENTS) next.set('segment', segment);
    const qs = next.toString();
    return qs ? `/contacts?${qs}` : '/contacts';
  }, [debounced, onlyBlocked, owner, segment]);

  React.useEffect(() => {
    if (window.location.pathname + window.location.search !== listUrl) {
      router.replace(listUrl, { scroll: false });
    }
  }, [listUrl, router]);

  const openContact = (id: string) => {
    saveListPosition(listUrl, contacts.length, id);
    router.push(`/contacts/${id}`);
  };

  // Вернулись из карточки клиента — догружаем те же страницы и встаём на место
  const restoredRef = React.useRef(false);
  React.useEffect(() => {
    if (restoredRef.current || isLoading) return;
    const saved = readListPosition();
    if (!saved || saved.url !== listUrl) {
      restoredRef.current = true;
      return;
    }
    if (contacts.length < saved.rows && hasNextPage) {
      if (!isFetchingNextPage) void fetchNextPage();
      return;
    }
    restoredRef.current = true;
    clearListPosition();
    requestAnimationFrame(() => restoreScroll(saved.y));
  }, [contacts.length, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading, listUrl]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={ru.contacts.searchPlaceholder}
          aria-label={ru.common.search}
          inputMode="search"
          className="max-w-xs flex-1"
        />
        <Select value={owner} onValueChange={setOwner}>
          <SelectTrigger className="w-full sm:w-56" aria-label={ru.contacts.filterOwner}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_OWNERS}>{ru.contacts.ownerAll}</SelectItem>
            <SelectItem value="me">{ru.contacts.ownerMine}</SelectItem>
            <SelectItem value="none">{ru.contacts.ownerNobody}</SelectItem>
            {canAssign
              ? (assignees.data?.items ?? []).map((person) => (
                  <SelectItem key={person.id} value={person.id}>
                    {person.name}
                  </SelectItem>
                ))
              : null}
          </SelectContent>
        </Select>
        <Select value={segment} onValueChange={setSegment}>
          <SelectTrigger className="w-full sm:w-56" aria-label="Сегмент vin2win">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SEGMENTS}>Все клиенты</SelectItem>
            {Object.entries(SEGMENT_LABEL).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="flex min-h-11 items-center gap-2 text-xs text-[var(--text-secondary)] md:min-h-0">
          <Switch
            checked={onlyBlocked}
            onCheckedChange={setOnlyBlocked}
            aria-label={ru.contacts.blocked}
          />
          {ru.contacts.blocked}
        </label>
        <Button
          variant="primary"
          className="ml-auto max-sm:w-full"
          onClick={() => setCreateOpen(true)}
        >
          <Plus aria-hidden />
          Новый контакт
        </Button>
      </div>
      <ContactCreateDialog open={createOpen} onOpenChange={setCreateOpen} />

      <Card className="overflow-hidden max-md:border-0 max-md:bg-transparent max-md:shadow-none">
        {isLoading ? (
          <TableSkeleton rows={8} columns={5} />
        ) : isError ? (
          <EmptyState
            title={ru.errors.loadFailed}
            hint={ru.errors.genericHint}
            action={
              <Button variant="secondary" size="sm" onClick={() => void refetch()}>
                {ru.common.retry}
              </Button>
            }
          />
        ) : contacts.length === 0 ? (
          <EmptyState
            icon={<Users className="size-5" aria-hidden />}
            title={ru.contacts.empty}
            hint={ru.contacts.emptyHint}
          />
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="text-2xs border-b border-[var(--border)] text-left text-[var(--text-muted)]">
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Клиент
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Контакты
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {ru.contacts.columnOwner}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Звонки
                    </th>
                    <th scope="col" className="hidden px-3 py-2.5 font-medium lg:table-cell">
                      vin2win
                    </th>
                    <th scope="col" className="hidden px-3 py-2.5 font-medium xl:table-cell">
                      {ru.contacts.columnNote}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {contacts.map((contact) => (
                    <tr
                      key={contact.id}
                      tabIndex={0}
                      role="button"
                      onClick={() => openContact(contact.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openContact(contact.id);
                        }
                      }}
                      className="cursor-pointer border-b border-[var(--border)] align-top transition-colors hover:bg-[var(--surface)]"
                    >
                      <td className="max-w-72 px-3 py-3">
                        <ClientCell contact={contact} />
                      </td>
                      <td className="px-3 py-3">
                        <p className="numeric whitespace-nowrap text-[var(--foreground)]">
                          {formatPhone(contact.phoneE164)}
                        </p>
                        {contact.marketplace?.email ? (
                          <p className="text-2xs mt-0.5 max-w-48 truncate text-[var(--text-muted)]">
                            {contact.marketplace.email}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-3">
                        <OwnerCell owner={contact.owner} />
                      </td>
                      <td className="px-3 py-3">
                        <CallsCell contact={contact} />
                      </td>
                      <td className="hidden px-3 py-3 lg:table-cell">
                        <PlatformCell account={contact.marketplace} />
                      </td>
                      <td className="hidden max-w-64 px-3 py-3 xl:table-cell">
                        {contact.note ? (
                          <p className="line-clamp-2 text-[var(--text-secondary)]">
                            {contact.note}
                          </p>
                        ) : (
                          <span className="text-[var(--text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="flex flex-col gap-2 md:hidden">
              {contacts.map((contact) => (
                <ContactCard
                  key={contact.id}
                  contact={contact}
                  onOpen={() => openContact(contact.id)}
                />
              ))}
            </ul>

            {hasNextPage ? (
              <div className="flex justify-center px-3 py-3">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={isFetchingNextPage}
                  onClick={() => void fetchNextPage()}
                >
                  {ru.calls.loadMore}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

/** Никнейм первым, под ним ФИО — так клиента видят и на площадке, и в CRM. */
function ClientCell({ contact }: { contact: ContactRow }) {
  const who = contactIdentity(contact);
  return (
    <div className="flex items-start gap-2.5">
      <Avatar name={who.primary} size="sm" />
      <div className="min-w-0">
        <p className="flex items-center gap-1.5">
          <span
            className={cn(
              'truncate text-sm font-semibold',
              moderationNameClass(contact.marketplace) ?? 'text-[var(--foreground)]',
              !who.hasName && 'numeric font-medium text-[var(--text-secondary)]',
            )}
          >
            {who.primary}
          </span>
          {contact.isBlocked ? (
            <Badge tone="danger">
              <Ban className="size-3" aria-hidden />
              {ru.contacts.blocked}
            </Badge>
          ) : null}
        </p>
        {who.fio ? (
          <p className="text-2xs mt-0.5 truncate text-[var(--text-secondary)]">
            <span className="text-[var(--text-muted)]">ФИО </span>
            {who.fio}
          </p>
        ) : null}
        {contact.company && contact.company !== who.primary ? (
          <p className="text-2xs mt-0.5 truncate text-[var(--text-muted)]">{contact.company}</p>
        ) : null}
      </div>
    </div>
  );
}

function OwnerCell({ owner }: { owner: ContactRow['owner'] }) {
  return owner ? (
    <span className="flex items-center gap-2 whitespace-nowrap text-[var(--foreground)]">
      <Avatar name={owner.name} size="sm" className="size-6 text-[10px]" />
      {owner.name}
    </span>
  ) : (
    <Badge tone="attention">{ru.contacts.ownerNone}</Badge>
  );
}

function CallsCell({ contact }: { contact: ContactRow }) {
  if (!contact.callsCount) return <span className="text-[var(--text-muted)]">Не звонили</span>;
  return (
    <div className="whitespace-nowrap">
      <p className="numeric font-semibold text-[var(--foreground)]">
        {pluralWithCount(contact.callsCount, 'звонок', 'звонка', 'звонков')}
      </p>
      {contact.lastCall ? (
        <p className="text-2xs mt-0.5 flex items-center gap-1 text-[var(--text-muted)]">
          <DirectionIcon
            direction={contact.lastCall.direction}
            status={contact.lastCall.status}
            className="size-3"
          />
          {formatRelative(contact.lastCall.startedAt)}
          {contact.lastCall.user ? ` · ${contact.lastCall.user.name}` : ''}
        </p>
      ) : null}
    </div>
  );
}

/** Состояние на площадке: доступ, объявления, когда был в сети. */
function PlatformCell({ account }: { account: ContactRow['marketplace'] }) {
  if (!account || account.removedAt) return <span className="text-[var(--text-muted)]">—</span>;
  const online = isOnline(account.lastOnlineAt);
  const seen = account.lastOnlineAt ?? account.lastSeenAt;
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        <AccessBadge account={account} />
        {account.profileType ? (
          <span className="text-2xs text-[var(--text-muted)]">
            {PROFILE_TYPE_LABEL[account.profileType]}
          </span>
        ) : null}
      </span>
      <span className="text-2xs numeric flex items-center gap-1 whitespace-nowrap text-[var(--text-secondary)]">
        {pluralWithCount(account.listingsActive, 'объявление', 'объявления', 'объявлений')}
        <span className="text-[var(--text-muted)]">·</span>
        {online ? (
          <span className="inline-flex items-center gap-1 text-[var(--success)]">
            <OnlineDot /> в сети
          </span>
        ) : (
          <span className="text-[var(--text-muted)]">
            {seen ? `был ${formatRelative(seen)}` : 'не заходил'}
          </span>
        )}
      </span>
    </div>
  );
}

function ContactCard({ contact, onOpen }: { contact: ContactRow; onOpen: () => void }) {
  return (
    <li className="surface-card">
      <button type="button" onClick={onOpen} className="flex w-full flex-col gap-3 p-3.5 text-left">
        <div className="flex flex-col gap-1.5">
          <ClientCell contact={contact} />
          {/* На узком экране номер не помещается справа — ставим под имя */}
          <p className="numeric truncate pl-[2.375rem] text-xs text-[var(--text-secondary)]">
            {formatPhone(contact.phoneE164)}
            {contact.marketplace?.email ? (
              <span className="text-[var(--text-muted)]"> · {contact.marketplace.email}</span>
            ) : null}
          </p>
        </div>
        {contact.marketplace && !contact.marketplace.removedAt ? (
          <PlatformCell account={contact.marketplace} />
        ) : null}
        <div className="text-2xs flex items-center justify-between gap-3 border-t border-[var(--border)] pt-2.5">
          <OwnerCell owner={contact.owner} />
          <span className="text-right">
            <CallsCell contact={contact} />
          </span>
        </div>
      </button>
    </li>
  );
}
