// Vues qui rassemblent des éléments de plusieurs dossiers (D-102) : récents, favoris, recherche.
import { useAnnounce } from '@newgate/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode, FileType } from '../../lib/api.ts';
import type { PathStep } from './details-panel.tsx';
import { NodeBrowser } from './node-browser.tsx';
import {
  useDriveFavorites,
  useDriveRecent,
  useDriveSearch,
  useDriveShared,
  useListing,
} from './queries.ts';

/** Limites du serveur (modules/drive/src/domain/search.ts). */
export const MAX_SEARCH_LENGTH = 100;
const MAX_SEARCH_WORDS = 8;

const pathOf = (node: DriveNode) => (node as { path?: readonly PathStep[] }).path ?? [];

export function RecentView() {
  const { t } = useTranslation();
  const listing = useListing(useDriveRecent());
  return (
    <NodeBrowser
      title={t('drive.recent')}
      listing={listing}
      caption={t('drive.recent')}
      empty={t('drive.recentEmpty')}
      pathOf={pathOf}
      showPath
    />
  );
}

/** Ce que d'autres partagent avec la personne ; rien ne s'y range, tout y a un autre propriétaire. */
export function SharedView() {
  const { t } = useTranslation();
  const listing = useListing(useDriveShared());
  return (
    <NodeBrowser
      title={t('drive.sharing.title')}
      listing={listing}
      caption={t('drive.sharing.title')}
      empty={t('drive.sharing.empty')}
      pathOf={pathOf}
      within="viewer"
      showSharing
    />
  );
}

export function FavoritesView() {
  const { t } = useTranslation();
  const listing = useListing(useDriveFavorites());
  return (
    <NodeBrowser
      title={t('drive.favorites')}
      listing={listing}
      caption={t('drive.favorites')}
      empty={t('drive.favoritesEmpty')}
      pathOf={pathOf}
      showPath
      onlyFavorites
    />
  );
}

export function SearchView({ q }: { q: string }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [type, setType] = useState<FileType>();
  const tooMany = q.split(/\s+/).length > MAX_SEARCH_WORDS;
  const search = useDriveSearch(tooMany ? '' : q, type);
  const listing = useListing(search);
  const title = q === '' ? t('drive.search.empty') : t('drive.search.title', { q });
  const none = t('drive.search.none', { q });

  // Nombre de résultats, dit une fois la recherche faite ; jamais celui d'une recherche précédente.
  const ready = search.data !== undefined && !search.isPlaceholderData && !search.isFetching;
  const count = listing.nodes.length;
  const more = listing.hasNextPage;
  // Une relecture ne redit rien : elle couvrirait l'annonce de l'action qui vient d'être faite.
  const said = useRef<string | null>(null);
  const asked = `${type ?? ''} ${q}`;
  useEffect(() => {
    if (!ready || said.current === asked) return;
    said.current = asked;
    announce(
      count === 0
        ? none
        : more
          ? t('drive.search.countMore', { count })
          : t('drive.search.count', { count }),
    );
  }, [ready, asked, count, more, none, announce, t]);

  return (
    <NodeBrowser
      title={title}
      {...(q === '' || tooMany
        ? {
            instead: (
              <p role={tooMany ? 'status' : undefined} className="py-6 text-muted">
                {tooMany
                  ? t('drive.search.tooManyWords', { count: MAX_SEARCH_WORDS })
                  : t('drive.search.start')}
              </p>
            ),
          }
        : {})}
      listing={listing}
      caption={title}
      empty={none}
      pathOf={pathOf}
      showPath
      filter={{ value: type, onChange: setType }}
    />
  );
}
