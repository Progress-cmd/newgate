// Page de l'appli Contacts : la liste par lettre et la fiche ouverte. Côte à côte dès 1024 px, un écran à la fois
// en dessous. Elle reste en place d'une fiche à l'autre, avec sa recherche et sa sélection.
import {
  Alert,
  Button,
  cx,
  Icon,
  type IconName,
  Spinner,
  useAnnounce,
  VisuallyHidden,
} from '@newgate/ui';
import { Link, useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type Contact } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { isWriting } from '../../lib/is-typing.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { runBatch } from '../../lib/run-batch.ts';
import { useServices } from '../../lib/services.ts';
import { useListKeys } from '../../lib/use-list-keys.ts';
import { useMedia } from '../../lib/use-media.ts';
import { useSelection } from '../../lib/use-selection.ts';
import { useSettled } from '../../lib/use-settled.ts';
import { initials } from '../../shell/account-menu.tsx';
import { ImportDialog } from '../../shell/import-dialog.tsx';
import { usePageActions } from '../../shell/page-actions.tsx';
import { SearchField } from '../../shell/search-field.tsx';
import { SelectionBar } from '../../shell/selection-bar.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { ContactCard } from './contact-card.tsx';
import { ContactForm } from './contact-form.tsx';
import { DuplicatesDialog, MERGED_MAX } from './duplicates.tsx';
import { GroupActions, GroupsDialog } from './groups.tsx';
import { isFromList, letterOf } from './place.ts';
import {
  useAddressBooks,
  useContactGroups,
  useContactList,
  useRefreshContacts,
} from './queries.ts';
import { downloadVcf } from './vcard.ts';

const WIDE = '(width >= 64rem)';
const NONE: ReadonlySet<string> = new Set();

function idOf(pathname: string): string | undefined {
  const part = pathname.split('/')[2] ?? '';
  try {
    return part === '' ? undefined : decodeURIComponent(part);
  } catch {
    // Adresse abîmée : la fiche sera dite introuvable.
    return part;
  }
}

/** Déjà supprimée ailleurs : c'est ce qui était demandé. */
const ignoreGone = (error: unknown) => {
  if (!(error instanceof ApiError) || error.status !== 404) throw error;
};

export function ContactsPage({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const navigate = useNavigate();
  const router = useRouter();
  const announce = useAnnounce();
  const wide = useMedia(WIDE);
  const online = useOnline();
  const refresh = useRefreshContacts();
  // Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown.
  const location: unknown = useLocation();
  const { pathname, state } = location as { pathname: string; state: unknown };
  /** Supprimés à l'écran ; le serveur ne le sait qu'une fois l'annulation passée. */
  const [hidden, setHidden] = useState(NONE);
  const inPath = idOf(pathname);
  // Une fiche supprimée à l'écran ne se rouvre pas par le bouton Suivant du navigateur.
  const opened = inPath === undefined || hidden.has(inPath) ? undefined : inPath;
  /** La fiche cache la liste : aucune touche ne vise ce qui y est coché. */
  const alone = !wide && opened !== undefined;
  const fromList = isFromList(state);

  const [typed, setTyped] = useState('');
  const query = useSettled(typed.trim());
  const books = useAddressBooks();
  const [book, setBook] = useState<string | null>(null);
  const groups = useContactGroups();
  /** Un seul filtre à la fois : un carnet, ou un groupe. */
  const [group, setGroup] = useState<string | null>(null);
  const contacts = useContactList(query, book, group);
  const items = useMemo(
    () =>
      (contacts.data?.pages.flatMap((page) => page.items) ?? []).filter((c) => !hidden.has(c.id)),
    [contacts.data, hidden],
  );
  const ids = useMemo(() => items.map((c) => c.id), [items]);
  const selection = useSelection(ids);
  const { selected } = selection;
  const page = usePageActions('contacts');
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  /** Doublons cherchés partout (`all`), ou fiches cochées à fusionner. */
  const [merging, setMerging] = useState<'all' | readonly Contact[] | null>(null);
  const [grouping, setGrouping] = useState<readonly Contact[] | null>(null);
  const target = book ?? (books.data?.find((b) => b.isDefault) ?? books.data?.[0])?.id;

  // --- La fiche ouverte

  const close = () => {
    if (fromList) router.history.back();
    else void navigate({ to: '/contacts', replace: true });
  };
  const listed = useRef<HTMLUListElement>(null);
  const before = useRef(opened);
  // Fermée : le focus revient à sa ligne, qui rentre aussi dans l'écran.
  useLayoutEffect(() => {
    const closed = before.current;
    before.current = opened;
    if (opened !== undefined || closed === undefined || isWriting()) return;
    const row = listed.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(closed)}"] a`);
    (row ?? document.querySelector<HTMLElement>('h1'))?.focus();
  }, [opened]);

  // --- Agir

  // La ligne ou la barre d'où part l'action disparaît : le focus va à la ligne qui prend sa place.
  const vacated = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (vacated.current === null) return;
    const at = vacated.current;
    vacated.current = null;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const links = listed.current?.querySelectorAll<HTMLElement>('li a') ?? [];
    const next = links[Math.min(at, links.length - 1)];
    (next ?? document.querySelector<HTMLElement>('h1'))?.focus();
  });
  const show = (targets: readonly Contact[]) => {
    const back = new Set(targets.map((c) => c.id));
    setHidden((now) => new Set([...now].filter((one) => !back.has(one))));
  };
  const send = async (targets: readonly Contact[], closing: boolean) => {
    const { failed } = await runBatch(
      targets,
      (c) => api.deleteContact(c.id).catch(ignoreGone),
      // L'onglet se ferme : ce qui attendrait son tour ne partirait jamais.
      closing ? targets.length : undefined,
    );
    await refresh();
    show(failed.map(({ item }) => item));
    if (failed.length > 0) {
      page.reportFailures(
        failed.map(({ item, error }) => ({ item: { name: item.name.full }, error })),
      );
    }
  };
  const remove = (asked: readonly Contact[]) => {
    // Un double clic ne doit pas envoyer la première suppression sous couvert de la seconde.
    const targets = asked.filter((c) => !hidden.has(c.id));
    if (targets.length === 0) return;
    const gone = new Set(targets.map((c) => c.id));
    vacated.current = Math.max(
      0,
      items.findIndex((c) => gone.has(c.id)),
    );
    page.report(null);
    selection.clear();
    setHidden((now) => new Set([...now, ...gone]));
    if (opened !== undefined && gone.has(opened)) close();
    page.notify(
      t('contacts.deleted', { count: targets.length }),
      () => {
        show(targets);
        announce(t('common.undo.done'));
        return Promise.resolve();
      },
      (closing) => send(targets, closing),
    );
  };
  // Toute la page chargée vient d'être supprimée : la suite prend sa place.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = contacts;
  const drained = items.length === 0 && hasNextPage && !isFetchingNextPage;
  useEffect(() => {
    if (drained) void fetchNextPage();
  }, [drained, fetchNextPage]);
  const chosen = items.filter((c) => selected.has(c.id));
  const exportAll = (targets: readonly Contact[]) => {
    const [only] = targets;
    downloadVcf(
      targets,
      targets.length === 1 && only !== undefined ? only.name.full : t('contacts.title'),
    );
    announce(t('contacts.exported', { count: targets.length }));
  };
  const [card, setCard] = useState<Contact | null>(null);
  useListKeys({
    ...(alone ? {} : { onSelectAll: selection.all }),
    onClear: () => {
      if (selected.size > 0 && !alone) selection.clear();
      else if (opened !== undefined) close();
    },
    onDelete: () => {
      if (chosen.length > 0 && !alone) remove(chosen);
      else if (card !== null && card.id === opened) remove([card]);
    },
  });
  useEffect(() => {
    if (selected.size > 0) announce(t('common.selection.count', { count: selected.size }));
  }, [selected, announce, t]);

  const filterButton = (
    key: string,
    icon: IconName,
    name: string,
    pressed: boolean,
    onPress: () => void,
    count?: number,
  ) => (
    <li key={key}>
      <button
        type="button"
        data-closes-drawer=""
        aria-pressed={pressed}
        className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-start hover:bg-surface aria-pressed:bg-tint aria-pressed:font-semibold aria-pressed:text-accent"
        onClick={onPress}
      >
        <Icon name={icon} />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>{' '}
        {count !== undefined && <span className="text-sm font-normal text-muted">{count}</span>}
      </button>
    </li>
  );
  const bookButton = (value: string | null, name: string) =>
    filterButton(
      value ?? '',
      value === null ? 'people' : 'folder',
      name,
      group === null && book === value,
      () => {
        setGroup(null);
        setBook(value);
      },
    );
  const Title = opened === undefined ? 'h1' : 'h2';

  return (
    <ShellLayout
      user={user}
      title={card !== null && card.id === opened ? card.name.full : t('contacts.title')}
      search={<SearchField label={t('contacts.search')} value={typed} onChange={setTyped} />}
      sidebar={{
        label: t('contacts.sidebar'),
        // Sur une fiche ouverte, le bouton flottant couvrirait son texte.
        actionOnlyWide: opened !== undefined,
        action: (
          <Button
            disabled={books.data === undefined}
            onClick={() => {
              setCreating(true);
            }}
          >
            <Icon name="plus" />
            {t('contacts.new')}
          </Button>
        ),
        content: (
          <>
            <ul aria-label={t('contacts.books')} className="flex flex-col gap-1">
              {bookButton(null, t('contacts.all'))}
              {/* Un seul carnet : le nommer n'apprend rien. */}
              {(books.data?.length ?? 0) > 1 && books.data?.map((b) => bookButton(b.id, b.name))}
            </ul>
            {(groups.data?.length ?? 0) > 0 && (
              <>
                <h2 className="mt-4 px-3 pb-1 text-sm font-semibold text-muted">
                  {t('contacts.groups.title')}
                </h2>
                <ul aria-label={t('contacts.groups.title')} className="flex flex-col gap-1">
                  {groups.data?.map(({ name, count }) =>
                    filterButton(
                      name,
                      'people',
                      name,
                      group === name,
                      () => {
                        setBook(null);
                        setGroup(name);
                      },
                      count,
                    ),
                  )}
                </ul>
              </>
            )}
          </>
        ),
      }}
    >
      {/* Hors de la liste, que la fiche cache sur petit écran. */}
      <div className="flex flex-col gap-3 not-empty:mb-3">{page.alerts}</div>
      <div className="lg:grid lg:grid-cols-[minmax(17rem,2fr)_minmax(0,3fr)] lg:gap-6">
        <section
          aria-label={t('contacts.list')}
          className={cx('flex min-w-0 flex-col gap-3 max-sm:gap-4', alone && 'hidden')}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Title
              tabIndex={-1}
              className="min-w-0 text-xl font-semibold outline-none [overflow-wrap:anywhere]"
            >
              {group ?? t('contacts.title')}
            </Title>
            {group === null && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setMerging('all');
                  }}
                >
                  {t('contacts.duplicates.open')}
                </Button>
                <Button
                  variant="secondary"
                  aria-label={t('contacts.import.title')}
                  onClick={() => {
                    setImporting(true);
                  }}
                >
                  {t('contacts.import.open')}
                </Button>
              </div>
            )}
          </div>
          {group !== null && (
            <GroupActions
              key={group}
              group={group}
              gone={hidden}
              onRenamed={(name) => {
                vacated.current = -1;
                setGroup(name);
                announce(t('contacts.groups.renamed'));
              }}
              onRemoved={() => {
                vacated.current = -1;
                setGroup(null);
                announce(t('contacts.groups.removed'));
              }}
            />
          )}
          {!online && <Alert tone="info">{t('contacts.offline')}</Alert>}
          {contacts.isError && <Alert tone="error">{problemMessage(t, contacts.error)}</Alert>}
          {contacts.isPending && <Spinner label={t('app.loading')} />}
          {/* Résultat de la recherche annoncé sans déplacer le focus (WCAG 4.1.3). */}
          <div role="status">
            {contacts.data !== undefined &&
              (items.length === 0
                ? !contacts.hasNextPage && (
                    <p className="text-muted">
                      {query !== ''
                        ? t('contacts.noMatch')
                        : t(group === null ? 'contacts.empty' : 'contacts.groups.empty')}
                    </p>
                  )
                : (query !== '' || book !== null || group !== null) && (
                    <VisuallyHidden>{t('contacts.found', { count: items.length })}</VisuallyHidden>
                  ))}
          </div>
          {selected.size > 0 && (
            <SelectionBar
              count={selected.size}
              actions={[
                { id: 'groups', label: t('contacts.groups.edit'), icon: 'people' },
                ...(chosen.length > 1 && chosen.length <= MERGED_MAX
                  ? [{ id: 'merge', label: t('contacts.duplicates.merge'), icon: 'copy' as const }]
                  : []),
                { id: 'export', label: t('contacts.export'), icon: 'download' },
                { id: 'delete', label: t('contacts.card.delete'), icon: 'trash' },
              ]}
              onAction={(action) => {
                if (action === 'groups') setGrouping(chosen);
                else if (action === 'merge') setMerging(chosen);
                else if (action === 'export') exportAll(chosen);
                else remove(chosen);
              }}
              onClear={() => {
                const [first] = selected;
                selection.clear();
                listed.current
                  ?.querySelector<HTMLElement>(`[data-node="${CSS.escape(first ?? '')}"] input`)
                  ?.focus();
              }}
            />
          )}
          {items.length > 0 && (
            <ul
              ref={listed}
              aria-label={t('contacts.list')}
              className="flex flex-col overflow-hidden rounded-md border border-border"
            >
              {items.map((contact, i) => {
                const here = letterOf(contact.name.full);
                const above = items[i - 1];
                const starts = above === undefined || letterOf(above.name.full) !== here;
                const checked = selected.has(contact.id);
                const isOpen = contact.id === opened;
                return (
                  <li key={contact.id} data-node={contact.id}>
                    {starts && (
                      <p
                        aria-hidden="true"
                        className="border-b border-border bg-surface px-4 py-1 text-sm max-sm:py-2 font-semibold text-muted"
                      >
                        {here}
                      </p>
                    )}
                    <div
                      className={cx(
                        'group flex items-center gap-2 border-b border-border px-2 max-sm:gap-3 max-sm:px-3',
                        checked || isOpen ? 'bg-tint' : 'hover:bg-surface',
                        isOpen && 'shadow-[inset_3px_0_0_var(--ng-color-accent)]',
                      )}
                    >
                      <span className="relative grid size-10 shrink-0 place-items-center pointer-coarse:size-11">
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={t('contacts.select', { name: contact.name.full })}
                          className={cx(
                            'peer absolute inset-0 z-10 m-auto size-6 cursor-pointer accent-accent',
                            // Au doigt, toute la pastille coche.
                            'pointer-coarse:size-full pointer-coarse:opacity-0 pointer-coarse:checked:size-6 pointer-coarse:checked:opacity-100',
                            !checked &&
                              selected.size === 0 &&
                              'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                          )}
                          onChange={(event) => {
                            // Un clic, donc, dont on lit la touche Maj.
                            if ((event.nativeEvent as MouseEvent).shiftKey)
                              selection.range(contact.id);
                            else selection.toggle(contact.id);
                          }}
                        />
                        <span
                          aria-hidden="true"
                          className={cx(
                            'grid size-9 place-items-center rounded-full bg-tint text-sm font-semibold text-accent peer-focus-visible:opacity-0',
                            isOpen && 'bg-bg',
                            checked || selected.size > 0
                              ? 'opacity-0 pointer-coarse:peer-not-checked:opacity-100'
                              : 'pointer-fine:group-hover:opacity-0',
                          )}
                        >
                          {initials(contact.name.full)}
                        </span>
                      </span>
                      <Link
                        to="/contacts/$contactId"
                        params={{ contactId: contact.id }}
                        state={{ contactFromList: opened === undefined || fromList }}
                        replace={opened !== undefined}
                        className="flex min-h-14 min-w-0 flex-1 flex-col justify-center rounded-sm py-2 max-sm:py-3"
                      >
                        <bdi className="font-medium break-words">{contact.name.full}</bdi>
                        {contact.emails[0] !== undefined && (
                          <bdi className="truncate text-sm text-muted">
                            {contact.emails[0].value}
                          </bdi>
                        )}
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {contacts.hasNextPage && (
            <Button
              variant="secondary"
              className="self-center"
              disabled={contacts.isFetchingNextPage}
              onClick={() => void contacts.fetchNextPage()}
            >
              {t('contacts.more')}
            </Button>
          )}
        </section>
        <section
          aria-label={t('contacts.card.pane')}
          className={cx(
            'min-w-0 self-start lg:not-low:sticky lg:not-low:top-14 lg:not-low:max-h-[calc(100dvh-3.5rem)] lg:not-low:overflow-y-auto lg:border-s lg:border-border lg:py-1 lg:ps-6',
            opened === undefined && 'max-lg:hidden',
          )}
        >
          {opened === undefined ? (
            <p className="py-10 text-center text-muted">{t('contacts.card.none')}</p>
          ) : (
            <ContactCard
              key={opened}
              contactId={opened}
              beside={wide}
              onRead={setCard}
              onClose={close}
              onDelete={(contact) => {
                remove([contact]);
              }}
              onExport={(contact) => {
                exportAll([contact]);
              }}
            />
          )}
        </section>
      </div>
      {page.toast}
      {creating && (
        <ContactForm
          contact={null}
          group={group ?? undefined}
          addressBookId={target}
          gone={hidden}
          onClose={() => {
            setCreating(false);
          }}
          onSaved={() => {
            announce(t('contacts.announce.saved'));
          }}
        />
      )}
      {merging !== null && (
        <DuplicatesDialog
          chosen={merging === 'all' ? null : merging}
          gone={hidden}
          // Après les suppressions en attente : la fiche gardée ne doit pas en être une.
          merge={(ids, version) => page.exclusive(() => api.mergeContacts(ids, version))}
          onMerged={(kept, removed) => {
            // La barre de sélection, d'où l'on vient, va disparaître.
            if (merging !== 'all') vacated.current = items.findIndex((c) => c.id === kept.id);
            selection.clear();
            if (opened !== undefined && removed.includes(opened)) {
              void navigate({
                to: '/contacts/$contactId',
                params: { contactId: kept.id },
                state: { contactFromList: fromList },
                replace: true,
              });
            }
            announce(t('contacts.duplicates.done'));
          }}
          onClose={() => {
            setMerging(null);
          }}
        />
      )}
      {grouping !== null && (
        <GroupsDialog
          contacts={grouping}
          onClose={() => {
            setGrouping(null);
          }}
          onSaved={() => {
            announce(t('contacts.groups.saved'));
          }}
        />
      )}
      {importing && books.data !== undefined && (
        <ImportDialog
          ns="contacts.import"
          accept=".vcf,text/vcard,text/x-vcard"
          reasons={['photoTooLarge', 'overQuota']}
          targets={books.data}
          // Après les suppressions en attente : les contacts encore au serveur seraient dits « déjà présents ».
          run={(file, addressBookId) =>
            page.exclusive(() => api.importContacts(file, addressBookId))
          }
          onImported={refresh}
          onClose={() => {
            setImporting(false);
          }}
        />
      )}
    </ShellLayout>
  );
}
