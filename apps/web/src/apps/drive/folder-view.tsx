import { Alert, Breadcrumb, Button } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type FileType } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { usePreference } from '../../lib/use-preference.ts';
import { NodeBrowser } from './node-browser.tsx';
import { useDriveChildren, useDriveNode, useListing } from './queries.ts';
import { parseSort } from './sort.ts';

/** Contenu d'un dossier, trié et filtré par le serveur, avec son fil d'Ariane. */
export function FolderView({ folderId }: { folderId: string }) {
  const { t } = useTranslation();
  const [stored] = usePreference('drive.sort');
  const sort = parseSort(stored);
  const [type, setType] = useState<FileType>();
  const folder = useDriveNode(folderId);
  const listing = useListing(
    useDriveChildren(folderId, {
      sort: sort.key,
      order: sort.order,
      ...(type === undefined ? {} : { type }),
    }),
  );
  const name = (n: { name: string }) => (n.name === '' ? t('drive.root') : n.name);

  // Une relecture qui échoue laisse la page en place (visionneuse et dialogues compris) : seuls un dossier
  // jamais lu ou un dossier disparu la remplacent.
  const missing = folder.error instanceof ApiError && folder.error.status === 404;
  if (folder.isError && (folder.data === undefined || missing)) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t('drive.title')}</h1>
        <Alert tone="error">
          {missing ? t('drive.folderNotFound') : problemMessage(t, folder.error)}
        </Alert>
        <div>
          <Button asChild variant="secondary">
            <Link to="/drive">{t('drive.trashPage.back')}</Link>
          </Button>
        </div>
      </div>
    );
  }

  const title = folder.data === undefined ? t('drive.title') : name(folder.data);
  const steps = folder.data === undefined ? [] : [...folder.data.path, folder.data];
  return (
    <NodeBrowser
      title={title}
      above={
        steps.length > 1 && (
          <Breadcrumb
            label={t('drive.breadcrumb')}
            items={steps.map((step, i) => ({
              id: step.nodeId,
              label: name(step),
              ...(i === steps.length - 1
                ? {}
                : { href: i === 0 ? '/drive' : `/drive/${step.nodeId}` }),
            }))}
            expandLabel={t('drive.expandPath')}
            renderLink={(item, className) => (
              <Link to={item.href} className={className} data-drop-folder={item.id}>
                {item.label}
              </Link>
            )}
          />
        )
      }
      listing={listing}
      caption={t('drive.caption', { name: title })}
      empty={t('drive.empty')}
      pathOf={() => steps}
      crumbs={steps}
      filter={{ value: type, onChange: setType }}
      sort={sort}
    />
  );
}
