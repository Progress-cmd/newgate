// Fenêtre « Filtrer la recherche » (D-130) : rien n'est demandé avant « Voir les résultats ».
import { Button, Dialog, useLiveRegion } from '@newgate/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SEARCH_TYPES } from '../../lib/api.ts';
import {
  choiceOf,
  FILTER_FIELD as FIELD,
  type PeriodProblem,
  readPeriod,
} from '../../shell/filters.ts';
import { FilterField as Field, PeriodField } from '../../shell/search-filters.tsx';
import type { SearchFilters } from './filters.ts';
import { FolderPicker, SHARED } from './folder-picker.tsx';
import { type MemberChoice, MemberField } from './member-field.tsx';
import { useDriveNode } from './queries.ts';

const OWNERS = ['', 'me', 'others', 'person'] as const;

export function FilterDialog({
  filters,
  start,
  onApply,
  onClose,
}: {
  filters: SearchFilters;
  /** Dossier d'où part le choix d'un dossier : celui affiché. */
  start: string | undefined;
  onApply: (filters: SearchFilters) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { region, announce } = useLiveRegion();
  const id = useId();
  const [type, setType] = useState<string>(filters.type ?? '');
  const [period, setPeriod] = useState(() => choiceOf(filters.when));
  const [owner, setOwner] = useState<(typeof OWNERS)[number]>(
    typeof filters.owner === 'object' ? 'person' : (filters.owner ?? ''),
  );
  const [person, setPerson] = useState<MemberChoice>(
    typeof filters.owner === 'object'
      ? {
          text: filters.owner.name,
          member: { type: 'user', email: null, ...filters.owner },
        }
      : { text: '', member: null },
  );
  const [folder, setFolder] = useState(filters.within);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<PeriodProblem | 'noPerson' | null>(null);
  const who = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  // Le bouton qui vient de choisir un dossier disparaît : le focus revient à celui qui en propose un.
  const [back, setBack] = useState(0);
  useEffect(() => {
    if (back > 0) choose.current?.focus();
  }, [back]);

  const apply = (form: HTMLFormElement) => {
    const read = readPeriod(form, period);
    if ('problem' in read) {
      setProblem(read.problem);
      read.field?.focus();
      return;
    }
    if (owner === 'person' && person.member === null) {
      setProblem('noPerson');
      who.current?.focus();
      return;
    }
    const wanted = SEARCH_TYPES.find((known) => known === type);
    onApply({
      ...(wanted === undefined ? {} : { type: wanted }),
      ...read,
      ...(owner === ''
        ? {}
        : owner === 'person'
          ? { owner: { id: person.member?.id ?? '', name: person.member?.name ?? '' } }
          : { owner }),
      ...(folder === undefined ? {} : { within: folder }),
    });
  };
  const chosenFolder = (picked: SearchFilters['within']) => {
    setFolder(picked);
    setPicking(false);
    setBack((n) => n + 1);
  };
  return (
    <Dialog open title={t('common.filters.title')} onClose={onClose}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply(event.currentTarget);
        }}
      >
        <Field id={`${id}-type`} label={t('drive.filters.type')}>
          <select
            id={`${id}-type`}
            data-autofocus
            value={type}
            className={FIELD}
            onChange={(e) => {
              setType(e.target.value);
            }}
          >
            {['', ...SEARCH_TYPES].map((value) => (
              <option key={value} value={value}>
                {t(value === '' ? 'drive.filters.any' : `drive.filter.${value}`)}
              </option>
            ))}
          </select>
        </Field>

        <PeriodField
          label={t('drive.filters.when')}
          value={period}
          problem={problem === 'noPerson' ? null : problem}
          onValue={(value) => {
            setProblem(null);
            setPeriod(value);
          }}
        />

        <Field id={`${id}-owner`} label={t('drive.filters.owner')}>
          <select
            id={`${id}-owner`}
            value={owner}
            className={FIELD}
            onChange={(e) => {
              setProblem(null);
              setOwner(OWNERS.find((o) => o === e.target.value) ?? '');
            }}
          >
            {OWNERS.map((value) => (
              <option key={value} value={value}>
                {t(`drive.filters.${value === '' ? 'anyOwner' : value}`)}
              </option>
            ))}
          </select>
        </Field>
        {owner === 'person' && (
          <div className="flex flex-col gap-1">
            <Field id={`${id}-who`} label={t('drive.filters.who')}>
              <MemberField
                ref={who}
                id={`${id}-who`}
                peopleOnly
                value={person}
                onValue={(value) => {
                  setProblem(null);
                  setPerson(value);
                }}
                announce={announce}
                helpId={`${id}-nobody`}
                className={FIELD}
                {...(problem === 'noPerson'
                  ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` }
                  : {})}
              />
            </Field>
            {problem === 'noPerson' && (
              <p id={`${id}-error`} role="alert" className="text-sm text-danger-text">
                {t('drive.filters.noPerson')}
              </p>
            )}
          </div>
        )}

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 font-medium">{t('common.filters.within')}</legend>
          {picking && start !== undefined ? (
            <Picking
              start={folder?.id ?? start}
              onChoose={chosenFolder}
              onCancel={() => {
                chosenFolder(folder);
              }}
            />
          ) : (
            <>
              <p className="[overflow-wrap:anywhere]">
                {folder === undefined
                  ? t('drive.filters.everywhere')
                  : folder.name === ''
                    ? t('drive.root')
                    : folder.name}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  ref={choose}
                  variant="secondary"
                  disabled={start === undefined}
                  onClick={() => {
                    setPicking(true);
                  }}
                >
                  {t('drive.filters.chooseFolder')}
                </Button>
                {folder !== undefined && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      chosenFolder(undefined);
                    }}
                  >
                    {t('drive.filters.anyFolder')}
                  </Button>
                )}
              </div>
            </>
          )}
        </fieldset>

        {region}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.dialog.cancel')}
          </Button>
          <Button type="submit">{t('common.filters.apply')}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Picking({
  start,
  onChoose,
  onCancel,
}: {
  start: string;
  onChoose: (folder: { id: string; name: string }) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [folderId, setFolderId] = useState(start);
  const folder = useDriveNode(folderId === SHARED ? undefined : folderId);
  const found = folder.isError ? undefined : folder.data;
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-3">
      <FolderPicker folderId={folderId} onOpen={setFolderId} withShared grabFocus />
      <div className="flex flex-wrap gap-2">
        {found !== undefined && (
          <Button
            variant="secondary"
            className="[overflow-wrap:anywhere]"
            onClick={() => {
              onChoose({ id: found.nodeId, name: found.name });
            }}
          >
            {t('drive.filters.here', { name: found.name === '' ? t('drive.root') : found.name })}
          </Button>
        )}
        <Button variant="ghost" onClick={onCancel}>
          {t('common.dialog.cancel')}
        </Button>
      </div>
    </div>
  );
}
