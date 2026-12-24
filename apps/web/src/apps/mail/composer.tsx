import { Alert, Button, Spinner, useAnnounce } from '@newgate/ui';
import type { RichTextHandle } from '@newgate/ui/rich-text';
import { useQuery } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import {
  type KeyboardEvent,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  type ApiClient,
  ApiError,
  type MailAddress,
  type MailAttachment,
  type MailDraft,
  type MailIdentity,
  type MailSignature,
  type PreparedDraft,
  type SentResult,
} from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { formatBytes } from '../../lib/format.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useMe } from '../../shell/shell-layout.tsx';
import { formatAddresses, parseAddresses } from './addresses.ts';
import { signatureBlock, startingBody, textToHtml } from './body-html.ts';
import { ConfirmDialog } from '../../shell/confirm-dialog.tsx';
import { createDraftSaver } from './draft-saver.ts';
import { type Editor, editorLabels, loadEditor } from './editor.ts';
import { MailLayout } from './mail-layout.tsx';
import { useIdentities, useRefreshMail, useSignatures } from './queries.ts';
import { RecipientField } from './recipient-field.tsx';
import { focusIsLost, Loading, PageHeading, useLeaveNotice } from './screen.tsx';
import type { ComposeSearch } from './search.ts';

/** Attente après la frappe avant d'enregistrer. */
const AUTOSAVE_MS = 2_000;
/** Premier nouvel essai après un échec, doublé à chaque fois jusqu'au plafond. */
const RETRY_MS = 10_000;
const MAX_RETRY_MS = 300_000;
/** Enregistrement en quittant : au-delà, demander plutôt que faire attendre. */
const LEAVE_SAVE_MS = 5_000;
const FIELDS = ['to', 'cc', 'bcc'] as const;
type FieldName = (typeof FIELDS)[number];

const EMPTY: PreparedDraft = { to: [], cc: [], bcc: [], subject: '', text: '', attachments: [] };

interface Loaded {
  draft: PreparedDraft;
  /** Brouillon repris : son texte, à montrer tel quel. */
  html?: string;
  /** Adresse d'expédition d'un brouillon repris. */
  from?: string | null;
  simplified?: boolean;
}

async function load(api: ApiClient, search: ComposeSearch, to?: MailAddress): Promise<Loaded> {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  if (search.draft !== undefined) {
    const { from, html, simplified, ...draft } = await api.getDraft(search.draft);
    return { draft, from, simplified, html: html ?? textToHtml(draft.text) };
  }
  if (search.reply !== undefined) {
    const all = search.all === true;
    return { draft: await api.prepareReply(search.reply, { all, timeZone }) };
  }
  if (search.forward !== undefined) {
    return { draft: await api.prepareForward(search.forward, { timeZone }) };
  }
  return { draft: to === undefined ? EMPTY : { ...EMPTY, to: [to] } };
}

/** Accord de la rédaction en cours avant de la quitter. */
interface LeaveGuard {
  mayLeave: () => Promise<boolean>;
}

interface Attached extends MailAttachment {
  key: number;
}

const mimeType = (type: string) =>
  /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream';

/** Entrée dans un champ d'une ligne : ne pas envoyer un message inachevé. */
const keepInForm = (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key === 'Enter') event.preventDefault();
};

const focusOnMount = (element: HTMLElement | null) => {
  element?.focus();
};

export function Composer({
  user,
  initial,
  to,
  onDraftSaved,
  onNew,
}: {
  user: AuthUser;
  initial: ComposeSearch;
  /** Destinataire déjà connu d'un nouveau message. */
  to?: MailAddress | undefined;
  onDraftSaved: (draftId: string) => void;
  /** Abandon de cette rédaction pour un nouveau message. */
  onNew: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const identities = useIdentities();
  const signatures = useSignatures();
  // Figé au montage : l'URL change ensuite avec chaque version du brouillon.
  const [source] = useState(initial);
  const [recipient] = useState(to);
  const loaded = useQuery({
    queryKey: ['mail', 'compose', source, recipient],
    queryFn: async () => {
      // L'éditeur arrive avec le contenu : le focus le trouve en place.
      const [content, Editor] = await Promise.all([load(api, source, recipient), loadEditor()]);
      return { ...content, Editor };
    },
    staleTime: Infinity,
    gcTime: 0,
  });
  const title = t(
    source.draft !== undefined
      ? 'mail.compose.draftTitle'
      : source.reply !== undefined
        ? 'mail.compose.replyTitle'
        : source.forward !== undefined
          ? 'mail.compose.forwardTitle'
          : 'mail.compose.title',
  );
  const queries = [loaded, identities, signatures];
  const error = loaded.error ?? identities.error;
  // Sans ses signatures, on écrit quand même.
  const known = signatures.data ?? (signatures.isError ? [] : undefined);
  const guard = useRef<LeaveGuard>(null);
  const startNew = async () => {
    if ((await guard.current?.mayLeave()) ?? true) onNew();
  };
  return (
    <MailLayout user={user} title={title} onNew={() => void startNew()}>
      {/* Ailleurs, le focus va au premier champ à remplir. */}
      <PageHeading ready={source.draft !== undefined && loaded.data !== undefined}>
        {title}
      </PageHeading>
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {queries.some(({ isPending }) => isPending) && <Loading queries={queries} />}
      {signatures.isError && signatures.data === undefined && (
        <Alert tone="info">{t('mail.compose.noSignatures')}</Alert>
      )}
      {identities.data?.length === 0 && <Alert tone="info">{t('mail.compose.noAddress')}</Alert>}
      {loaded.data !== undefined && identities.data?.[0] !== undefined && known !== undefined && (
        <ComposeForm
          guard={guard}
          user={user}
          loaded={loaded.data}
          source={source}
          identities={identities.data}
          signatures={known}
          onDraftSaved={onDraftSaved}
        />
      )}
    </MailLayout>
  );
}

function ComposeForm({
  guard,
  user,
  loaded,
  source,
  identities,
  signatures,
  onDraftSaved,
}: {
  guard: Ref<LeaveGuard>;
  user: AuthUser;
  loaded: Loaded & { Editor: Editor };
  source: ComposeSearch;
  identities: readonly MailIdentity[];
  signatures: readonly MailSignature[];
  onDraftSaved: (draftId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const leaveNotice = useLeaveNotice();
  const online = useOnline();
  const refresh = useRefreshMail();
  const me = useMe(user);
  const prefix = useId();
  const id = (name: string) => `${prefix}-${name}`;

  const [recipients, setRecipients] = useState(() => ({
    to: formatAddresses(loaded.draft.to),
    cc: formatAddresses(loaded.draft.cc),
    bcc: formatAddresses(loaded.draft.bcc),
  }));
  const [subject, setSubject] = useState(loaded.draft.subject);
  const [identityId, setIdentityId] = useState(
    () =>
      identities.find((i) => i.id === loaded.draft.identityId || i.email === loaded.from)?.id ??
      identities[0]?.id,
  );
  const signatureOf = (identity: string | undefined) => {
    const email = identities.find((i) => i.id === identity)?.email;
    return signatureBlock(signatures.find((s) => s.email === email)?.html ?? null);
  };
  /** Signature posée par l'écran : elle suit l'adresse tant que personne n'y touche. */
  const signed = useRef(signatureOf(identityId));
  const [start] = useState(
    () => loaded.html ?? startingBody(loaded.draft.text, signatureOf(identityId)),
  );
  const [html, setHtml] = useState(start);
  const [attachments, setAttachments] = useState<Attached[]>(() =>
    loaded.draft.attachments.map(({ blobId, name, type, size }, key) => ({
      ...{ key, blobId, name, type: mimeType(type), size },
    })),
  );
  const nextKey = useRef(loaded.draft.attachments.length);

  const draft: MailDraft = {
    ...(identityId === undefined ? {} : { identityId }),
    to: parseAddresses(recipients.to).valid,
    cc: parseAddresses(recipients.cc).valid,
    bcc: parseAddresses(recipients.bcc).valid,
    subject,
    html,
    attachments: attachments.map(({ blobId, name, type, size }) => ({ blobId, name, type, size })),
  };
  const content = JSON.stringify(draft);
  const [savedContent, setSavedContent] = useState(content);
  const [everSaved, setEverSaved] = useState(false);
  const dirty = content !== savedContent;
  /** Adresses incorrectes : le brouillon ne les garde pas. */
  const incomplete = FIELDS.some((field) => parseAddresses(recipients[field]).invalid.length > 0);

  const [saver] = useState(() =>
    createDraftSaver({ api, draftId: source.draft ?? null, inReplyTo: loaded.draft.inReplyTo }),
  );
  const [saving, setSaving] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [failures, setFailures] = useState(0);
  const [fileError, setFileError] = useState<{ name: string; error: unknown } | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [left, setLeft] = useState<Partial<Record<FieldName, boolean>>>({});
  const [confirming, setConfirming] = useState(false);
  /** Question « Envoyer sans objet ? » affichée. */
  const [noSubject, setNoSubject] = useState(false);
  const [refused, setRefused] = useState<SentResult['refused']>([]);
  /** Message parti, jeté ou page quittée : plus rien à enregistrer ni à suivre dans l'URL. */
  const finished = useRef(false);
  /** Départ en cours : l'URL ne suit plus le brouillon. */
  const quitting = useRef(false);
  /** Envoi en cours ; vrai s'il n'y a plus rien à voir ici. */
  const outcome = useRef<Promise<boolean> | null>(null);
  /** Réponse attendue à « Quitter sans enregistrer ? ». */
  const [asking, setAsking] = useState<{ answer: (leave: boolean) => void } | null>(null);
  const editor = useRef<RichTextHandle>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const attachButton = useRef<HTMLButtonElement>(null);

  const persist = async (): Promise<string> => {
    setSaving(true);
    try {
      const saved = await saver.save(draft);
      setSavedContent(content);
      setSaveError(null);
      setFailures(0);
      // Annoncé une fois : pas à chaque enregistrement, toutes les deux secondes.
      if (!everSaved && !sending) announce(t('mail.compose.saved'));
      setEverSaved(true);
      if (!finished.current && !quitting.current) onDraftSaved(saved);
      return saved;
    } finally {
      setSaving(false);
    }
  };

  const autosave = useEffectEvent(() => {
    persist().catch((caught: unknown) => {
      setSaveError(caught);
      setFailures((n) => n + 1);
    });
  });
  useEffect(() => {
    // Hors ligne, l'essai attend le retour de la connexion.
    if (!dirty || sending || confirming || !online) return undefined;
    const delay =
      failures === 0 ? AUTOSAVE_MS : Math.min(RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS);
    const timer = setTimeout(autosave, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [content, dirty, sending, confirming, online, failures]);

  // Retour en ligne : essai rapide, sans attendre le délai d'un échec.
  useEffect(() => {
    if (!online) return undefined;
    return () => {
      setFailures(0);
    };
  }, [online]);

  /** Rien ne se perd en quittant, ou la personne l'accepte. */
  const mayLeave = async (): Promise<boolean> => {
    if (finished.current) return true;
    if (outcome.current !== null) {
      quitting.current = true;
      const gone = await outcome.current;
      quitting.current = gone;
      return gone;
    }
    const whole = !incomplete && uploads === 0;
    if (whole && !dirty) return true;
    quitting.current = true;
    if (whole && online) {
      const saved = persist().then(
        () => true,
        (caught: unknown) => {
          setSaveError(caught);
          return false;
        },
      );
      const late = new Promise<boolean>((resolve) => {
        setTimeout(resolve, LEAVE_SAVE_MS, false);
      });
      if (await Promise.race([saved, late])) return true;
    }
    const leave = await new Promise<boolean>((answer) => {
      setAsking({ answer });
    });
    setAsking(null);
    quitting.current = leave;
    return leave;
  };
  useImperativeHandle(guard, () => ({ mayLeave }));
  useBlocker({ shouldBlockFn: async () => !(await mayLeave()), enableBeforeUnload: false });

  // Page quittée malgré tout (déconnexion, abandon accepté) : enregistrer ce qui peut l'être.
  const leaving = useEffectEvent(() => {
    // Un envoi enregistre lui-même son contenu : une écriture de plus le ferait échouer.
    const busy = outcome.current !== null;
    quitting.current = true;
    if (finished.current || busy || !dirty) return;
    finished.current = true;
    void saver.save(draft).then(refresh, () => undefined);
  });
  useEffect(
    () => () => {
      leaving();
    },
    [],
  );
  useEffect(() => {
    if (!dirty && !incomplete && uploads === 0 && !sending) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    globalThis.addEventListener('beforeunload', warn);
    return () => {
      globalThis.removeEventListener('beforeunload', warn);
    };
  }, [dirty, incomplete, uploads, sending]);

  // Réponse : le curseur au-dessus de la citation ; nouveau message et transfert : les destinataires.
  const firstField = id('to');
  useEffect(() => {
    if (source.reply === undefined) {
      if (source.draft === undefined && focusIsLost()) document.getElementById(firstField)?.focus();
      return;
    }
    editor.current?.focus();
  }, [source, firstField]);

  const writeFrom = (identity: string) => {
    setIdentityId(identity);
    const next = signatureOf(identity);
    if (editor.current?.swapBlock(signed.current, next) === true) signed.current = next;
  };

  const problemOf = (field: FieldName): string | null => {
    const { invalid } = parseAddresses(recipients[field]);
    if (invalid.length > 0) return t('mail.compose.invalid', { list: invalid.join(', ') });
    if (!showErrors) return null;
    const none = draft.to.length + draft.cc.length + draft.bcc.length === 0;
    return field === 'to' && none ? t('mail.compose.noRecipient') : null;
  };

  /** Vrai si le message est parti sans rien laisser à lire ici. */
  const deliver = async (): Promise<boolean> => {
    try {
      await persist();
      const result = await saver.send();
      finished.current = true;
      void refresh();
      announce(t('mail.compose.sent'));
      setRefused(result.refused);
      if (result.refused.length > 0) {
        setSending(false);
        return false;
      }
      leaveNotice(t('mail.compose.sent'));
      return true;
    } catch (caught) {
      setError(caught);
      setSending(false);
      return false;
    }
  };

  const send = async (withoutSubject = false) => {
    const none = draft.to.length + draft.cc.length + draft.bcc.length === 0;
    const wrong =
      FIELDS.find((field) => parseAddresses(recipients[field]).invalid.length > 0) ??
      (none ? 'to' : undefined);
    if (wrong !== undefined) {
      setShowErrors(true);
      document.getElementById(id(wrong))?.focus();
      return;
    }
    if (!withoutSubject && subject.trim() === '') {
      setNoSubject(true);
      return;
    }
    setError(null);
    setFileError(null);
    setSending(true);
    outcome.current = deliver();
    const gone = await outcome.current;
    outcome.current = null;
    // Déjà en route vers la page demandée pendant l'envoi : ne pas l'en détourner.
    if (gone && !quitting.current) await navigate({ to: '/mail' });
  };

  const discard = async () => {
    setConfirming(false);
    finished.current = true;
    try {
      await saver.discard();
      void refresh();
      announce(t('mail.announce.discarded'));
      leaveNotice(t('mail.announce.discarded'));
      await navigate({ to: '/mail' });
    } catch (caught) {
      finished.current = false;
      setError(caught);
    }
  };

  const attach = async (files: readonly File[]) => {
    setFileError(null);
    const limit = Number(me.data?.entitlements.mailMaxMessageMb ?? Infinity) * 2 ** 20;
    for (const file of files) {
      setUploads((n) => n + 1);
      try {
        // Refus du serveur annoncé sans envoyer le fichier pour rien.
        if (file.size > limit) throw new ApiError(413, '/problems/message-too-large');
        const { blobId } = await api.uploadMailAttachment(file);
        const key = nextKey.current;
        nextKey.current += 1;
        const name = file.name.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '_').slice(0, 255);
        const added = { key, blobId, name, type: mimeType(file.type), size: file.size };
        setAttachments((list) => [...list, added]);
        announce(t('mail.announce.attached', { name }));
      } catch (caught) {
        setFileError({ name: file.name, error: caught });
      } finally {
        setUploads((n) => n - 1);
      }
    }
  };

  if (refused.length > 0) {
    return (
      <>
        <Alert tone="error">
          <p ref={focusOnMount} tabIndex={-1} className="outline-none">
            {t('mail.compose.partlySent')}
          </p>
          <ul className="list-disc ps-5">
            {refused.map(({ email, reason }) => (
              <li key={email} className="[overflow-wrap:anywhere]">
                {t(`mail.compose.refused.${reason}`, { email })}
              </li>
            ))}
          </ul>
        </Alert>
        <Link to="/mail" className="self-start text-accent underline">
          {t('mail.compose.backToMail')}
        </Link>
      </>
    );
  }

  const input = 'w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text';
  return (
    <form
      noValidate
      className="flex flex-col gap-4 max-sm:gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sending && uploads === 0) void send();
      }}
    >
      {loaded.simplified === true && <Alert tone="info">{t('mail.compose.convertsHtml')}</Alert>}
      {identities.length > 1 && (
        <div className="flex flex-col gap-1">
          <label htmlFor={id('from')} className="font-medium">
            {t('mail.compose.from')}
          </label>
          <select
            id={id('from')}
            value={identityId}
            disabled={sending}
            className={input}
            onChange={(e) => {
              writeFrom(e.target.value);
            }}
          >
            {identities.map((identity) => (
              <option key={identity.id} value={identity.id}>
                {identity.email}
              </option>
            ))}
          </select>
        </div>
      )}
      {FIELDS.map((field) => {
        const problem = showErrors || left[field] === true ? problemOf(field) : null;
        return (
          <div key={field} className="flex flex-col gap-1">
            <label htmlFor={id(field)} className="font-medium">
              {t(`mail.compose.${field}`)}
            </label>
            <RecipientField
              id={id(field)}
              value={recipients[field]}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="email"
              readOnly={sending}
              aria-invalid={problem === null ? undefined : true}
              aria-describedby={
                problem !== null ? id(`${field}-error`) : field === 'to' ? id('hint') : undefined
              }
              className={input}
              onKeyDown={keepInForm}
              onBlur={() => {
                setLeft((fields) => ({ ...fields, [field]: true }));
              }}
              onValue={(value) => {
                setRecipients((r) => ({ ...r, [field]: value }));
              }}
            />
            {problem !== null && (
              <p id={id(`${field}-error`)} className="text-sm text-danger-text">
                {problem}
              </p>
            )}
            {field === 'to' && problem === null && (
              <p id={id('hint')} className="text-sm text-muted">
                {t('mail.compose.recipientsHint')}
              </p>
            )}
          </div>
        );
      })}
      <div className="flex flex-col gap-1">
        <label htmlFor={id('subject')} className="font-medium">
          {t('mail.compose.subject')}
        </label>
        <input
          id={id('subject')}
          value={subject}
          maxLength={900}
          readOnly={sending}
          className={input}
          onKeyDown={keepInForm}
          onChange={(e) => {
            setSubject(e.target.value);
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <span id={id('text')} className="font-medium">
          {t('mail.compose.text')}
        </span>
        <loaded.Editor
          ref={editor}
          initialHtml={start}
          labels={editorLabels(t)}
          labelledBy={id('text')}
          readOnly={sending}
          onChange={setHtml}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Button
          ref={attachButton}
          variant="secondary"
          className="self-start"
          disabled={sending}
          onClick={() => filesInput.current?.click()}
        >
          {t('mail.compose.attach')}
        </Button>
        <input
          ref={filesInput}
          type="file"
          multiple
          hidden
          aria-label={t('mail.compose.attach')}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            void attach(files);
          }}
        />
        {attachments.length > 0 && (
          <ul
            aria-label={t('mail.compose.attachments')}
            className="flex flex-col divide-y divide-border rounded-md border border-border"
          >
            {attachments.map((item) => (
              <li
                key={item.key}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <bdi>{item.name}</bdi>{' '}
                  <span className="text-sm text-muted">
                    {formatBytes(item.size, i18n.language)}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  disabled={sending}
                  aria-label={t('mail.compose.removeNamed', { name: item.name })}
                  onClick={() => {
                    setAttachments((list) => list.filter((a) => a.key !== item.key));
                    announce(t('mail.announce.removed', { name: item.name }));
                    attachButton.current?.focus();
                  }}
                >
                  {t('mail.compose.remove')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {uploads > 0 && <Spinner label={t('mail.compose.uploading')} />}
        {fileError !== null && (
          <Alert tone="error">
            <bdi>{fileError.name}</bdi> {problemMessage(t, fileError.error)}
          </Alert>
        )}
      </div>
      {(error ?? saveError) !== null && (
        <Alert tone="error">{problemMessage(t, error ?? saveError)}</Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={sending || uploads > 0}>
          {t(sending ? 'mail.compose.sending' : 'mail.compose.send')}
        </Button>
        <Button
          variant="secondary"
          disabled={sending}
          onClick={() => {
            setConfirming(true);
          }}
        >
          {t('mail.compose.discard')}
        </Button>
        <span className="text-sm text-muted">
          {saving
            ? t('mail.compose.saving')
            : dirty
              ? t('mail.compose.unsaved')
              : incomplete
                ? t('mail.compose.savedExceptInvalid')
                : everSaved && t('mail.compose.saved')}
        </span>
      </div>
      {asking !== null && (
        <ConfirmDialog
          title={t('mail.compose.confirmLeave')}
          text={t('mail.compose.confirmLeaveText')}
          action={t('mail.compose.leave')}
          onConfirm={() => {
            asking.answer(true);
          }}
          onClose={() => {
            asking.answer(false);
          }}
        />
      )}
      {noSubject && (
        <ConfirmDialog
          title={t('mail.compose.confirmNoSubject')}
          text={t('mail.compose.confirmNoSubjectText')}
          action={t('mail.compose.sendWithoutSubject')}
          tone="primary"
          returnFocusTo={() => document.getElementById(id('subject'))}
          onConfirm={() => {
            setNoSubject(false);
            void send(true);
          }}
          onClose={() => {
            setNoSubject(false);
          }}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title={t('mail.compose.confirmDiscard')}
          text={t('mail.compose.confirmDiscardText')}
          action={t('mail.compose.discard')}
          onConfirm={() => void discard()}
          onClose={() => {
            setConfirming(false);
          }}
        />
      )}
    </form>
  );
}
