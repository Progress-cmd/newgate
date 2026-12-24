// Page de l'appli Mail : la liste d'un dossier ou d'une recherche, et le message ouvert. Côte à côte dès 1024 px,
// un écran à la fois en dessous. Elle reste en place d'un dossier ou d'un message à l'autre.
import { Alert, Button, cx, Icon, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Mailbox, MESSAGE_FILTERS } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { isWriting } from '../../lib/is-typing.ts';
import { useDragToFolder } from '../../lib/use-drag-to-folder.ts';
import { useListKeys } from '../../lib/use-list-keys.ts';
import { useMedia } from '../../lib/use-media.ts';
import { useSelection } from '../../lib/use-selection.ts';
import { useStable } from '../../lib/use-stable.ts';
import { ConfirmDialog } from '../../shell/confirm-dialog.tsx';
import { HistorySearch } from '../../shell/history-search.tsx';
import { usePageActions } from '../../shell/page-actions.tsx';
import { type BarAction, SelectionBar } from '../../shell/selection-bar.tsx';
import { MailLayout } from './mail-layout.tsx';
import { RedirectBanner } from './redirect-banner.tsx';
import { MessagePane } from './message-pane.tsx';
import { MessageRow } from './message-rows.tsx';
import { MoveDialog } from './move-dialog.tsx';
import { type MailView, placeOf, SEARCH, viewOf } from './place.ts';
import { filed, shownIn } from './filing.ts';
import { mailboxName, useMailboxes, useMessageList, useRefreshMail } from './queries.ts';
import { Loading, Notice, PageHeading } from './screen.tsx';
import { type Target, useMailActions } from './use-mail-actions.ts';
import { useMailKeys } from './use-mail-keys.ts';

const MAX_SEARCH_LENGTH = 200;
/** Assez large pour la liste et le message côte à côte. */
const WIDE = '(width >= 64rem)';

export function MailPage({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const navigate = useNavigate();
  const router = useRouter();
  const announce = useAnnounce();
  const wide = useMedia(WIDE);
  // Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown.
  const location: unknown = useLocation();
  const { pathname, state } = location as { pathname: string; state: unknown };
  const place = placeOf(pathname);
  const { q, filter, back } = viewOf(state);
  const view = useMemo<MailView>(() => ({ q, filter, back }), [q, filter, back]);

  const boxes = useMailboxes();
  const all = useMemo(() => boxes.data ?? [], [boxes.data]);
  const box = place.search
    ? undefined
    : all.find((b) =>
        place.mailboxId === undefined ? b.role === 'inbox' : b.id === place.mailboxId,
      );
  const current = place.search ? undefined : (place.mailboxId ?? box?.id);
  const folder = place.search ? SEARCH : (current ?? '');
  const { list, items } = useMessageList(
    {
      ...(current === undefined ? {} : { mailboxId: current }),
      ...(place.search ? { q } : {}),
      ...(filter === null ? {} : { filter }),
    },
    place.search ? q !== '' : current !== undefined,
  );
  const ids = useMemo(() => items.map((m) => m.id), [items]);
  const selection = useSelection(ids);
  const page = usePageActions(folder);
  const actions = useMailActions(page, all, current);
  const refresh = useRefreshMail();
  const [dialog, setDialog] = useState<{ kind: 'move' | 'destroy'; targets: Target[] } | null>(
    null,
  );
  const [emptying, setEmptying] = useState(false);

  const opened = place.messageId;
  /** Le message ouvert cache la liste : ce qui y est coché ne se voit plus, aucune touche ne le vise. */
  const alone = !wide && opened !== undefined;
  const fromList = (state as { mailFromList?: unknown } | null)?.mailFromList === true;
  const name = place.search
    ? q === ''
      ? t('mail.search.title')
      : t('mail.search.results', { q })
    : box === undefined
      ? t('mail.title')
      : mailboxName(t, box);

  // --- Le message ouvert

  /** Rang du message ouvert : il peut quitter la liste (lu, sous « Non lus »), pas sa place. */
  const rank = useRef(-1);
  useEffect(() => {
    const at = opened === undefined ? -1 : ids.indexOf(opened);
    if (opened === undefined || at !== -1) rank.current = at;
  }, [opened, ids]);

  const show = (id: string | null) => {
    if (id === null && fromList) {
      router.history.back();
      return;
    }
    void (id === null
      ? navigate({
          to: '/mail/$mailboxId',
          params: { mailboxId: folder },
          state: { mailView: view },
          replace: true,
        })
      : navigate({
          to: '/mail/$mailboxId/$messageId',
          params: { mailboxId: folder, messageId: id },
          state: { mailView: view, mailFromList: opened === undefined || fromList },
          replace: opened !== undefined,
        }));
  };
  /** Message voisin de celui qui est ouvert, sans les brouillons ni ceux qui s'en vont. */
  const neighbour = (step: 1 | -1, without: ReadonlySet<string> = new Set()): string | null => {
    const gone = opened === undefined || !ids.includes(opened);
    // Le message ouvert a quitté la liste : le suivant a pris son rang.
    for (
      let i = rank.current + (gone && step === 1 ? 0 : step);
      i >= 0 && i < items.length;
      i += step
    ) {
      const item = items[i];
      if (item !== undefined && !item.draft && !without.has(item.id)) return item.id;
    }
    return null;
  };
  /** Des messages s'en vont : à côté de la liste, le suivant s'ouvre à la place du message ouvert. */
  const leaving = (targets: readonly Target[]) => {
    const without = new Set(targets.map((m) => m.id));
    if (opened === undefined || !without.has(opened)) return;
    show(wide ? (neighbour(1, without) ?? neighbour(-1, without)) : null);
  };

  // Fermé : le focus revient à sa ligne, qui rentre aussi dans l'écran.
  const listed = useRef<HTMLUListElement>(null);
  const before = useRef(opened);
  useLayoutEffect(() => {
    const closed = before.current;
    before.current = opened;
    if (opened !== undefined || closed === undefined || isWriting()) return;
    const row = listed.current?.querySelector<HTMLElement>(`[data-node="${closed}"] a`);
    (row ?? document.querySelector<HTMLElement>('h1'))?.focus();
  }, [opened]);

  // Une action retire la barre, la ligne ou le dialogue d'où elle est partie : le focus va à la ligne qui prend la
  // place de la première, sinon au titre. Sans effet s'il est resté quelque part.
  const vacated = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (vacated.current === null || dialog !== null) return;
    if (document.activeElement === null || document.activeElement === document.body) {
      const links = listed.current?.querySelectorAll<HTMLElement>('li > a') ?? [];
      const next = links[Math.min(vacated.current, links.length - 1)];
      (next ?? document.querySelector<HTMLElement>('h1'))?.focus();
    }
    if (!page.busy) vacated.current = null;
  });
  const vacate = (targets: readonly Target[]) => {
    const gone = new Set(targets.map((m) => m.id));
    vacated.current = Math.max(
      0,
      items.findIndex((m) => gone.has(m.id)),
    );
  };

  // --- Agir

  const targetsOf = (wanted: ReadonlySet<string>): Target[] =>
    items.filter((m) => wanted.has(m.id));
  /** On peut ranger là l'un de ces messages ; un brouillon ne se fait pas en déplaçant. */
  const receives = (to: Mailbox, targets: readonly Target[]) =>
    to.role !== 'drafts' && targets.some((m) => filed(m, to, current, all) !== null);
  const move = (wanted: readonly Target[], to: Mailbox) => {
    const targets = wanted.filter((m) => filed(m, to, current, all) !== null);
    if (page.busy || targets.length === 0) return;
    leaving(targets);
    vacate(targets);
    selection.clear();
    void actions.move(targets, to);
  };
  const remove = (targets: readonly Target[]) => {
    if (page.busy || targets.length === 0) return;
    // Selon où sont vraiment les messages : l'un d'eux a pu bouger depuis un autre appareil.
    const trash = actions.withRole('trash');
    if (targets.every((m) => shownIn(m, current, all)?.role === 'trash')) {
      setDialog({ kind: 'destroy', targets: [...targets] });
    } else if (trash !== undefined) move(targets, trash);
  };
  const run = (id: string, targets: readonly Target[]) => {
    const to = (role: 'archive' | 'junk' | 'inbox') => {
      const target = actions.withRole(role);
      // Un brouillon n'est ni à archiver, ni indésirable.
      if (target !== undefined) {
        move(
          targets.filter((m) => !m.draft),
          target,
        );
      }
    };
    switch (id) {
      case 'archive':
        to('archive');
        break;
      case 'junk':
        to('junk');
        break;
      case 'notJunk':
        to('inbox');
        break;
      case 'delete':
        remove(targets);
        break;
      case 'move':
        setDialog({ kind: 'move', targets: [...targets] });
        break;
      case 'read':
        void actions.read(targets, true);
        break;
      case 'unread':
        // Le garder ouvert le marquerait lu de nouveau.
        if (targets.some((m) => m.id === opened)) show(null);
        // Son marquage « lu », à l'ouverture, peut ne pas avoir encore répondu.
        void actions.read(
          targets.map((m) => (m.id === opened ? { ...m, seen: true } : m)),
          false,
        );
        break;
      case 'follow':
        void actions.follow(targets, !targets.every((m) => m.flagged));
        break;
    }
  };

  const chosen = targetsOf(selection.selected);
  const role = box?.role ?? null;
  const allRead = chosen.every((m) => m.seen);
  const barActions: BarAction[] = [
    ...(role === 'archive' || role === 'drafts'
      ? []
      : [{ id: 'archive', label: t('mail.actions.archive'), icon: 'archive' } as const]),
    {
      id: 'delete',
      label: t(role === 'trash' ? 'mail.actions.deleteForever' : 'mail.actions.delete'),
      icon: 'trash',
    },
    { id: 'move', label: t('mail.actions.move'), icon: 'move' },
    allRead
      ? { id: 'unread', label: t('mail.actions.unread'), icon: 'mail' }
      : { id: 'read', label: t('mail.actions.read'), icon: 'mail-open' },
    {
      id: 'follow',
      label: t(chosen.every((m) => m.flagged) ? 'mail.actions.unfollow' : 'mail.actions.follow'),
      icon: 'star',
    },
    ...(role === 'junk'
      ? [{ id: 'notJunk', label: t('mail.actions.notJunk'), icon: 'mail' } as const]
      : role === 'drafts' || role === 'sent'
        ? []
        : [{ id: 'junk', label: t('mail.actions.junk'), icon: 'junk' } as const]),
  ];

  const onCheck = useStable((id: string, extend: boolean) => {
    if (extend) selection.range(id);
    else selection.toggle(id);
  });
  const onFollow = useStable((id: string) => {
    run('follow', targetsOf(new Set([id])));
  });
  const { selected } = selection;
  useEffect(() => {
    if (selected.size > 0) announce(t('common.selection.count', { count: selected.size }));
  }, [selected, announce, t]);

  /** Message ouvert, donné par son volet une fois lu. */
  const [openedTarget, setOpenedTarget] = useState<Target | null>(null);
  const underHand = (): readonly Target[] =>
    chosen.length > 0 && !alone
      ? chosen
      : openedTarget !== null && openedTarget.id === opened
        ? [openedTarget]
        : [];
  const awaited = useRef<string | null>(null);
  const openAwaited = useEffectEvent(() => {
    const from = awaited.current;
    awaited.current = null;
    if (from === null || from !== opened) return;
    const id = neighbour(1);
    if (id !== null) show(id);
  });
  useEffect(() => {
    openAwaited();
  }, [items.length]);
  const step = (by: 1 | -1) => {
    if (opened !== undefined) {
      const id = neighbour(by);
      if (id !== null) show(id);
      else if (by === 1 && list.hasNextPage) {
        // Le suivant est sur la page d'après : il s'ouvre quand elle arrive.
        awaited.current = opened;
        void list.fetchNextPage();
      }
      return;
    }
    const links = [...(listed.current?.querySelectorAll<HTMLElement>('li > a') ?? [])];
    const at = links.findIndex((link) =>
      link.parentElement?.contains(document.activeElement ?? null),
    );
    links[at === -1 ? 0 : at + by]?.focus();
  };
  useListKeys({
    ...(alone ? {} : { onSelectAll: selection.all }),
    onClear: () => {
      if (selected.size > 0 && !alone) selection.clear();
      else if (opened !== undefined) show(null);
    },
    onDelete: () => {
      remove(underHand());
    },
  });
  const compose = (search: { reply?: string; all?: true; forward?: string }) => {
    if (search.reply === undefined && search.forward === undefined) {
      void navigate({ to: '/mail/compose', search: {} });
    } else if (opened !== undefined) void navigate({ to: '/mail/compose', search });
  };
  useMailKeys({
    next: () => {
      step(1);
    },
    previous: () => {
      step(-1);
    },
    archive: () => {
      if (role !== 'archive' && role !== 'drafts') run('archive', underHand());
    },
    follow: () => {
      run('follow', underHand());
    },
    unread: () => {
      run('unread', underHand());
    },
    compose: () => {
      compose({});
    },
    ...(opened === undefined
      ? {}
      : {
          reply: () => {
            compose({ reply: opened });
          },
          replyAll: () => {
            compose({ reply: opened, all: true });
          },
          forward: () => {
            compose({ forward: opened });
          },
        }),
  });

  const drag = useDragToFolder<Target>({
    grab: (id) => targetsOf(selected.has(id) ? selected : new Set([id])),
    accepts: (targets, id) => {
      const to = all.find((b) => b.id === id);
      return to !== undefined && receives(to, targets);
    },
    label: (count) => t('mail.list.dragged', { count }),
    onMove: (targets, id) => {
      const to = all.find((b) => b.id === id);
      if (to !== undefined) move(targets, to);
    },
  });

  // --- La liste

  const [refreshing, setRefreshing] = useState(false);
  const reload = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const fresh = await refresh();
    setRefreshing(false);
    if (fresh) announce(t('mail.announce.refreshed'));
  };
  // Page ajoutée : le bouton a pu disparaître, le focus va au premier message de plus.
  const firstAdded = useRef<number | null>(null);
  useEffect(() => {
    if (firstAdded.current === null) return;
    const next = listed.current?.querySelectorAll<HTMLElement>('li > a')[firstAdded.current];
    if (next === undefined) return;
    next.focus();
    firstAdded.current = null;
  }, [items.length]);
  const more = async () => {
    if (list.isFetchingNextPage) return;
    const count = items.length;
    firstAdded.current = count;
    const { data, isError } = await list.fetchNextPage();
    const now = new Set(data?.pages.flatMap((p) => p.items.map((m) => m.id))).size;
    if (isError || now <= count) {
      firstAdded.current = null;
      return;
    }
    announce(t('mail.announce.more', { count: now - count }));
  };

  const empty = async (id: string) => {
    setEmptying(false);
    page.report(null);
    if (opened !== undefined) show(null);
    try {
      await page.exclusive(() => api.emptyMailbox(id));
      announce(t('mail.announce.emptied'));
    } catch (caught) {
      page.report(caught);
    }
    await refresh();
  };

  // Le nombre de résultats est dit une fois par recherche.
  const said = useRef('');
  const sayResults = useEffectEvent(() => {
    const key = `${q}\n${filter ?? ''}`;
    if (!place.search || said.current === key) return;
    said.current = key;
    const count = items.length;
    announce(
      count === 0
        ? t('mail.search.none')
        : list.hasNextPage
          ? t('mail.search.countMore', { count })
          : t('mail.search.count', { count }),
    );
  });
  const known = list.data !== undefined;
  useEffect(() => {
    if (known) sayResults();
  }, [known, q, filter]);

  const loading = list.isPending && !boxes.isError && !(place.search && q === '');
  const someSelected = selected.size > 0 && selected.size < items.length;
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAll.current !== null) selectAll.current.indeterminate = someSelected;
  }, [someSelected]);

  return (
    <MailLayout
      user={user}
      reading={opened !== undefined}
      title={
        openedTarget !== null && openedTarget.id === opened
          ? openedTarget.subject === ''
            ? t('mail.list.noSubject')
            : openedTarget.subject
          : place.search
            ? t('mail.search.title')
            : name
      }
      current={current}
      drag={drag}
      search={
        <HistorySearch
          key="search"
          label={t('mail.search.label')}
          maxLength={MAX_SEARCH_LENGTH}
          pathname={place.search ? SEARCH : (place.mailboxId ?? '')}
          q={place.search ? q : ''}
          onSearch={(text) => {
            void navigate({
              to: '/mail/$mailboxId',
              params: { mailboxId: SEARCH },
              state: { mailView: { q: text, filter: null, back: place.search ? back : folder } },
              replace: place.search,
            });
          }}
          onClear={() => {
            void navigate(
              back === null || back === ''
                ? { to: '/mail', replace: true }
                : { to: '/mail/$mailboxId', params: { mailboxId: back }, replace: true },
            );
          }}
        />
      }
    >
      {/* Au téléphone, le message ouvert garde toute la place. */}
      <div className={cx(opened !== undefined && 'max-lg:hidden')}>
        <RedirectBanner />
      </div>
      <div className="lg:grid lg:grid-cols-[minmax(17rem,2fr)_minmax(0,3fr)] lg:gap-6">
        <section
          aria-label={name}
          className={cx(
            'flex min-w-0 flex-col gap-3 max-sm:gap-4',
            opened !== undefined && 'max-lg:hidden',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PageHeading
              key={folder}
              level={opened === undefined ? 1 : 2}
              ready={opened === undefined && (place.search || box !== undefined || boxes.isFetched)}
            >
              {name}
            </PageHeading>
            <div className="flex flex-wrap gap-2">
              {(role === 'trash' || role === 'junk') && items.length > 0 && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setEmptying(true);
                  }}
                >
                  {t(role === 'trash' ? 'mail.list.emptyTrash' : 'mail.list.emptyJunk')}
                </Button>
              )}
              <button
                type="button"
                title={t('mail.refresh')}
                aria-busy={refreshing}
                className="grid size-10 place-items-center rounded-md text-muted hover:bg-surface pointer-coarse:size-11"
                onClick={() => void reload()}
              >
                <Icon name="refresh" />
                <VisuallyHidden>{t('mail.refresh')}</VisuallyHidden>
              </button>
            </div>
          </div>
          {place.search && <p className="text-sm text-muted">{t('mail.search.scope')}</p>}
          {(role === 'trash' || role === 'junk') && (
            <p className="text-sm text-muted">{t('mail.list.purged')}</p>
          )}
          <Notice key={`notice ${folder}`} />
          {page.alerts}
          <div role="group" aria-label={t('mail.filter.label')} className="flex flex-wrap gap-2">
            {([null, ...MESSAGE_FILTERS] as const).map((f) => (
              <button
                key={f ?? 'all'}
                type="button"
                aria-pressed={filter === f}
                className="min-h-8 rounded-full border border-border px-3 text-sm hover:bg-surface aria-pressed:border-accent aria-pressed:bg-tint aria-pressed:font-semibold aria-pressed:text-accent pointer-coarse:min-h-11"
                onClick={() => {
                  if (filter === f) return;
                  void navigate({
                    to: '/mail/$mailboxId',
                    params: { mailboxId: folder },
                    state: { mailView: { ...view, filter: f } },
                    replace: true,
                  });
                }}
              >
                {t(`mail.filter.${f ?? 'all'}`)}
              </button>
            ))}
          </div>
          {list.isError && <Alert tone="error">{problemMessage(t, list.error)}</Alert>}
          {loading && <Loading queries={[boxes, list]} />}
          {known && items.length === 0 && (
            <p className="text-muted">
              {t(
                place.search
                  ? 'mail.search.none'
                  : filter === null
                    ? 'mail.list.empty'
                    : 'mail.filter.none',
              )}
            </p>
          )}
          {items.length > 0 && (
            <>
              {selected.size === 0 ? (
                <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 px-4 text-sm text-muted">
                  <input
                    ref={selectAll}
                    type="checkbox"
                    checked={false}
                    className="size-6 accent-accent"
                    onChange={selection.all}
                  />
                  {t('mail.list.selectAll')}
                </label>
              ) : (
                <SelectionBar
                  count={selected.size}
                  actions={barActions}
                  busy={page.busy}
                  onAction={(id) => {
                    run(id, chosen);
                  }}
                  onClear={() => {
                    const [first] = selected;
                    selection.clear();
                    listed.current
                      ?.querySelector<HTMLElement>(`[data-node="${first ?? ''}"] input`)
                      ?.focus();
                  }}
                />
              )}
              {/* N'écoute que le glisser ; « Déplacer » en est l'équivalent au clavier. */}
              <ul
                ref={listed}
                aria-label={place.search ? t('mail.list.results') : t('mail.list.label', { name })}
                className="flex flex-col divide-y divide-border overflow-hidden rounded-md border border-border"
                {...drag.handlers}
              >
                {items.map((message) => (
                  <MessageRow
                    key={message.id}
                    message={message}
                    folder={folder}
                    view={view}
                    outgoing={message.draft || role === 'sent' || role === 'drafts'}
                    opened={message.id === opened}
                    replace={opened !== undefined}
                    fromList={opened === undefined || fromList}
                    checked={selected.has(message.id)}
                    selecting={selected.size > 0}
                    onCheck={onCheck}
                    onFollow={onFollow}
                  />
                ))}
              </ul>
            </>
          )}
          {list.hasNextPage && (
            <Button variant="secondary" className="self-center" onClick={() => void more()}>
              {t('mail.list.more')}
            </Button>
          )}
        </section>
        <section
          aria-label={t('mail.message.pane')}
          className={cx(
            'min-w-0 self-start lg:not-low:sticky lg:not-low:top-14 lg:not-low:max-h-[calc(100dvh-3.5rem)] lg:not-low:overflow-y-auto lg:border-s lg:border-border lg:py-1 lg:ps-6',
            opened === undefined && 'max-lg:hidden',
          )}
        >
          {opened === undefined ? (
            <p className="py-10 text-center text-muted">{t('mail.message.none')}</p>
          ) : (
            <MessagePane
              key={opened}
              messageId={opened}
              folder={folder}
              folderName={name}
              view={view}
              boxes={all}
              busy={page.busy}
              onRead={setOpenedTarget}
              onError={page.report}
              onAction={run}
              onClose={() => {
                show(null);
              }}
              onMove={(target, to) => {
                move([target], to);
              }}
            />
          )}
        </section>
      </div>
      {page.toast}
      {dialog?.kind === 'move' && (
        <MoveDialog
          count={dialog.targets.length}
          boxes={all.filter((b) => receives(b, dialog.targets))}
          onChoose={(to) => {
            setDialog(null);
            move(dialog.targets, to);
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'destroy' && (
        <ConfirmDialog
          title={
            dialog.targets.length === 1
              ? t('mail.actions.confirmDelete')
              : t('mail.actions.confirmDeleteMany', { count: dialog.targets.length })
          }
          text={t('mail.actions.confirmDeleteText')}
          action={t('mail.actions.deleteForever')}
          onConfirm={() => {
            setDialog(null);
            leaving(dialog.targets);
            selection.clear();
            vacate(dialog.targets);
            void actions.destroy(dialog.targets);
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {emptying && box !== undefined && (
        <ConfirmDialog
          title={t('mail.list.confirmEmpty', { name })}
          text={t('mail.list.confirmEmptyText')}
          action={t('mail.actions.deleteForever')}
          onConfirm={() => void empty(box.id)}
          onClose={() => {
            setEmptying(false);
          }}
        />
      )}
    </MailLayout>
  );
}
