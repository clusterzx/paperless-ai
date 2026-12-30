import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useLocation, useParams } from 'wouter';
import {
  ArrowLeft,
  Download,
  ExternalLink,
  FileText,
  History,
  MessageSquareText,
  Files,
  Play,
  Save,
  ScanText,
  Scissors,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { ActivityItem, DocumentDetail, StoragePathInfo } from '@shared/api';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  LinkButton,
  Select,
  Skeleton,
  Tabs,
  TagInput,
  tabPanelProps,
  Textarea,
  useConfirm,
  useToast,
} from '../components/ui';
import { ChatScroll, Composer, MessageView, useChatStream } from '../components/chat';
import { DocumentPager } from '../components/documentPager';
import { StatusIcon, useArchive } from '../components/documents';
import { VersionsPanel } from '../components/versions';
import { RunWorkflowModal } from '../components/workflowEditor';
import { editablePdf, PageEditorModal, SplitModal } from '../components/pdfEditor';
import { ShareModal } from '../components/shareLinks';
import { NotesPanel } from '../components/notes';
import { ApiError, del, errorMessage, get, patch, post } from '../lib/api';
import { useAsync, useUnsavedChanges } from '../lib/hooks';
import { cn, formatDate, timeAgo } from '../lib/format';
import { useMetadata, type MetadataLookup } from '../lib/metadata';
import { useLiveEvents } from '../lib/live';
import { useSession } from '../lib/session';
import { CustomFieldInput, fieldDraftValue } from '../components/customFieldInput';
import { kindOf } from '@shared/fileTypes';
import { showsPdfInFrame } from '../lib/pdf';
import { t } from '../lib/i18n';

const PdfViewer = lazy(() => import('../components/PdfViewer'));

export type TabId = 'details' | 'text' | 'versions' | 'notes' | 'activity' | 'chat';

interface Draft {
  title: string;
  created: string;
  correspondent: string;
  documentType: string;
  tags: string[];
  asn: string;
  /** Built-in archive: id of the storage path ('' = none). */
  storagePath: string;
  fields: Record<string, string>;
}

function draftOf(d: DocumentDetail, meta: MetadataLookup): Draft {
  const fields: Record<string, string> = {};
  for (const f of d.custom_fields) {
    const def = meta.customFields.find((c) => c.id === f.field);
    if (def) fields[def.name] = fieldDraftValue(def, f.value);
  }
  return {
    title: d.title,
    created: d.created ?? '',
    correspondent: meta.correspondentName(d.correspondent) ?? '',
    documentType: meta.documentTypeName(d.document_type) ?? '',
    tags: d.tags.map((tag) => meta.tagName(tag)),
    asn: d.archive_serial_number != null ? String(d.archive_serial_number) : '',
    storagePath: d.storage_path != null ? String(d.storage_path) : '',
    fields,
  };
}

/** Longest text shown in the viewer (a huge CSV export stays fast; the download has all of it). */
const VIEWER_TEXT_CHARS = 200_000;

function Viewer({ doc }: { doc: DocumentDetail }) {
  const url = `/api/documents/${doc.id}/file`;
  const type = doc.mime_type ?? '';
  const kind = kindOf(type);
  // The archived PDF of an Office document or e-mail is what the file URL gives by default.
  if (doc.has_archive || kind === 'pdf' || !type) {
    if (showsPdfInFrame(navigator, (query) => window.matchMedia(query).matches)) {
      return <iframe title={doc.title} src={url} className="h-full w-full border-0 bg-surface-2" />;
    }
    return (
      <Suspense fallback={<Skeleton className="h-full" />}>
        <PdfViewer key={`${doc.id}-${doc.current_version ?? ''}`} url={url} title={doc.title} />
      </Suspense>
    );
  }
  if (/^image\//.test(type) && !/tiff/.test(type)) {
    return (
      <div className="flex h-full items-start justify-center overflow-auto bg-surface-2 p-4">
        <img src={`${url}?original=true`} alt={doc.title} className="max-w-full shadow-card" />
      </div>
    );
  }
  // HTML as it was sent – without scripts, forms or remote content (sandbox here and in the file's own CSP).
  if (kind === 'html') {
    return <iframe title={doc.title} src={`${url}?original=true`} sandbox="" className="h-full w-full border-0 bg-white" />;
  }
  if (kind === 'text' || kind === 'mail') {
    const text = doc.content ?? '';
    return (
      <div className="h-full overflow-auto bg-surface-2 p-4">
        <pre className="mx-auto max-w-3xl whitespace-pre-wrap break-words rounded-xl bg-surface p-5 font-mono text-xs leading-relaxed text-fg shadow-card ring-1 ring-border">
          {text.length > VIEWER_TEXT_CHARS ? `${text.slice(0, VIEWER_TEXT_CHARS)}\n\n…` : text || t('(empty)')}
        </pre>
        <div className="mx-auto mt-3 flex max-w-3xl justify-end">
          <LinkButton size="sm" variant="ghost" href={`${url}?original=true&inline=false`} icon={<Download className="size-4" />}>
            {kind === 'mail' ? t('Download the e-mail') : t('Download the file')}
          </LinkButton>
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-full items-center justify-center p-6">
      <EmptyState icon={<FileText className="size-6" />} title={t('No preview for this file type')}>
        <LinkButton href={`${url}?original=true&inline=false`} icon={<Download className="size-4" />}>
          {t('Download')}
        </LinkButton>
      </EmptyState>
    </div>
  );
}

function DetailsForm({
  doc,
  meta,
  onSaved,
}: {
  doc: DocumentDetail;
  meta: MetadataLookup & { reload: () => void };
  onSaved: (d: DocumentDetail) => void;
}) {
  const toast = useToast();
  const original = useMemo(() => draftOf(doc, meta), [doc, meta]);
  const [draft, setDraft] = useState<Draft>(original);
  useEffect(() => setDraft(original), [original]);
  const [busy, setBusy] = useState(false);
  const [newField, setNewField] = useState('');
  const dirty = JSON.stringify(draft) !== JSON.stringify(original);
  useUnsavedChanges(dirty);
  const readOnly = doc.role === 'viewer';
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  // Storage paths of the document's library (folder view, built-in archive).
  const builtin = doc.library_id != null;
  const storagePaths = useAsync(
    (signal) => (builtin ? get<StoragePathInfo[]>('/api/storage-paths', signal) : Promise.resolve([] as StoragePathInfo[])),
    [builtin],
  );
  const pathsOfLibrary = (storagePaths.data ?? []).filter((sp) => sp.libraryId === doc.library_id);
  const save = async () => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = {};
      if (draft.title !== original.title) body.title = draft.title;
      if (draft.created !== original.created) body.created = draft.created || null;
      if (draft.correspondent !== original.correspondent) body.correspondent = draft.correspondent.trim() || null;
      if (draft.documentType !== original.documentType) body.documentType = draft.documentType.trim() || null;
      if (JSON.stringify(draft.tags) !== JSON.stringify(original.tags)) body.tags = draft.tags;
      if (draft.asn !== original.asn) body.archiveSerialNumber = draft.asn ? Number(draft.asn) : null;
      if (draft.storagePath !== original.storagePath) body.storagePath = draft.storagePath ? Number(draft.storagePath) : null;
      const changedFields = Object.entries(draft.fields).filter(([k, v]) => original.fields[k] !== v);
      if (changedFields.length) body.customFields = changedFields.map(([field_name, value]) => ({ field_name, value }));
      const res = await patch<{ document: DocumentDetail; notes: string[] }>(`/api/documents/${doc.id}`, body);
      for (const n of res.notes) toast.error(n);
      toast.success(t('Saved'));
      meta.reload();
      onSaved(res.document);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const unusedFields = meta.customFields.filter((f) => !(f.name in draft.fields));
  return (
    <div className="space-y-4">
      {readOnly && (
        <Alert tone="info">{t('You can view this document; changing it needs the editor role in its library.')}</Alert>
      )}
      <Field label={t('Title')}>
        <Input value={draft.title} onChange={(e) => set({ title: e.target.value })} disabled={readOnly} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Date')}>
          <Input type="date" value={draft.created} onChange={(e) => set({ created: e.target.value })} disabled={readOnly} />
        </Field>
        <Field label="ASN" hint={t('Archive serial number')}>
          <Input type="number" min={0} value={draft.asn} onChange={(e) => set({ asn: e.target.value })} disabled={readOnly} />
        </Field>
        <Field label={t('Correspondent')}>
          <Input
            list="doc-correspondents"
            value={draft.correspondent}
            onChange={(e) => set({ correspondent: e.target.value })}
            disabled={readOnly}
          />
          <datalist id="doc-correspondents">
            {meta.correspondents.map((c) => (
              <option key={c.id} value={c.name} />
            ))}
          </datalist>
        </Field>
        <Field label={t('Document type')}>
          <Input
            list="doc-types"
            value={draft.documentType}
            onChange={(e) => set({ documentType: e.target.value })}
            disabled={readOnly}
          />
          <datalist id="doc-types">
            {meta.documentTypes.map((c) => (
              <option key={c.id} value={c.name} />
            ))}
          </datalist>
        </Field>
        {(pathsOfLibrary.length > 0 || draft.storagePath) && (
          <Field label={t('Storage path')} hint={t('Where the file goes in the folder view.')}>
            <Select value={draft.storagePath} onChange={(e) => set({ storagePath: e.target.value })} disabled={readOnly}>
              <option value="">{t('None (the template of the folder view)')}</option>
              {pathsOfLibrary.map((sp) => (
                <option key={sp.id} value={sp.id}>
                  {sp.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <Field label={t('Tags')}>
        <TagInput
          value={draft.tags}
          onChange={(tags) => set({ tags })}
          suggestions={meta.tags.map((tag) => tag.name)}
          colorOf={(name) => meta.tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase())?.color}
          disabled={readOnly}
        />
      </Field>
      {Object.keys(draft.fields).length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          {Object.entries(draft.fields).map(([name, value]) => {
            const def = meta.customFields.find((c) => c.name === name);
            return (
              <Field key={name} label={name} className={def?.data_type === 'longtext' ? 'sm:col-span-2' : undefined}>
                <CustomFieldInput
                  field={def}
                  value={value}
                  onChange={(v) => set({ fields: { ...draft.fields, [name]: v } })}
                  disabled={readOnly}
                />
              </Field>
            );
          })}
        </div>
      )}
      {!readOnly && unusedFields.length > 0 && (
        <div className="flex items-center gap-2">
          <select
            className="input h-8 w-auto text-sm"
            value={newField}
            onChange={(e) => setNewField(e.target.value)}
            aria-label={t('Add custom field')}
          >
            <option value="">{t('Add a custom field…')}</option>
            {unusedFields.map((f) => (
              <option key={f.id} value={f.name}>
                {f.name}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="ghost"
            disabled={!newField}
            onClick={() => {
              set({ fields: { ...draft.fields, [newField]: '' } });
              setNewField('');
            }}
          >
            {t('Add')}
          </Button>
        </div>
      )}
      {!readOnly && (
        <div className="flex gap-2 pt-2">
          <Button variant="primary" icon={<Save className="size-4" />} loading={busy} disabled={!dirty} onClick={save}>
            {t('Save')}
          </Button>
          <Button variant="ghost" disabled={!dirty || busy} onClick={() => setDraft(original)}>
            {t('Discard')}
          </Button>
        </div>
      )}
    </div>
  );
}

function ActivityList({ docId, version, onChanged }: { docId: number; version: string | undefined; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const activity = useAsync((signal) => get<ActivityItem[]>(`/api/documents/${docId}/activity`, signal), [docId, version]);
  const undo = async (item: ActivityItem) => {
    if (!item.undo) return;
    const message =
      item.kind === 'version'
        ? t('The version that was current before becomes current again.')
        : item.kind === 'deleted'
          ? t('The document is restored from the trash.')
          : t('The previous values are restored.');
    if (!(await confirm({ title: t('Undo this change?'), message, confirmLabel: t('Undo'), danger: true }))) return;
    const eventUndo = (force: boolean) => post(`/api/documents/${docId}/events/${item.undo!.id}/undo`, { force });
    try {
      if (item.undo.kind === 'history') await post('/api/history/revert', { documentIds: [docId] });
      else {
        try {
          await eventUndo(false);
        } catch (err) {
          // Changed again since then: the later change would be overwritten – ask first.
          if (!(err instanceof ApiError && err.body?.code === 'undo_conflict')) throw err;
          if (!(await confirm({ title: t('Undo anyway?'), message: err.message, confirmLabel: t('Undo anyway'), danger: true })))
            return;
          await eventUndo(true);
        }
      }
      toast.success(t('Undone'));
      await activity.reload();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  if (activity.error) return <Alert tone="danger">{activity.error}</Alert>;
  if (!activity.data) return <Skeleton className="h-40" />;
  if (!activity.data.length) return <EmptyState icon={<History className="size-6" />} title={t('Nothing recorded yet')} />;
  return (
    <ol className="relative space-y-4 border-l border-border pl-5">
      {activity.data.map((a, i) => (
        <li key={i} className="relative">
          <span
            className={cn(
              'absolute top-1.5 -left-[25px] size-2.5 rounded-full ring-4 ring-surface',
              a.kind === 'ai' ? 'bg-accent' : a.kind === 'ocr' ? 'bg-info' : a.kind === 'workflow' ? 'bg-success' : 'bg-muted',
            )}
          />
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className={cn('font-medium', a.reverted && 'line-through opacity-60')}>{a.title}</span>
            {a.reverted && <Badge tone="warn">{t('undone')}</Badge>}
          </div>
          <div className="text-xs text-muted">
            {formatDate(a.at, true)} · {timeAgo(a.at)}
            {a.actor ? ` · ${a.actor}` : ''}
          </div>
          {a.details && a.details.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-xs">
              {a.details.map((d, j) => (
                <li key={j}>
                  <span className="text-muted">{d.field}:</span> <span className="text-faint line-through">{show(d.before)}</span>{' '}
                  → <span>{show(d.after)}</span>
                </li>
              ))}
            </ul>
          )}
          {a.undo && (
            <Button size="sm" variant="ghost" className="mt-1" icon={<Undo2 className="size-3.5" />} onClick={() => undo(a)}>
              {t('Undo')}
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '–';
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

function DocChat({ docId }: { docId: number }) {
  const chat = useChatStream(`/api/chat/document/${docId}`);
  const send = (text: string) => chat.send(text, (history, message) => ({ message, history: history.slice(-12) }));
  return (
    <div className="flex h-[60vh] min-h-0 flex-col">
      <ChatScroll deps={[chat.messages]}>
        <div className="space-y-5 py-2">
          {!chat.messages.length && (
            <p className="py-6 text-center text-sm text-muted">{t('Ask anything about this document.')}</p>
          )}
          {chat.messages.map((m, i) => (
            <MessageView key={i} message={m} />
          ))}
        </div>
      </ChatScroll>
      <Composer onSend={send} busy={chat.busy} onStop={chat.stop} placeholder={t('Ask about this document…')} />
    </div>
  );
}

export default function DocumentPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const toast = useToast();
  const confirm = useConfirm();
  const meta = useMetadata();
  const archive = useArchive();
  const { session } = useSession();
  const [, navigate] = useLocation();
  // ?tab=chat (links from the history, the review and the command menu) opens that tab.
  const [tab, setTab] = useState<TabId>(() => {
    const param = new URLSearchParams(window.location.search).get('tab');
    return param === 'text' || param === 'versions' || param === 'notes' || param === 'activity' || param === 'chat'
      ? param
      : 'details';
  });
  const [runWorkflow, setRunWorkflow] = useState(false);
  // ?split=1 (a stack in the inbox) opens the split dialog with a suggestion of the AI.
  const [fromInbox] = useState(() => new URLSearchParams(window.location.search).get('split') === '1');
  const [pdfEdit, setPdfEdit] = useState<'pages' | 'split' | null>(fromInbox ? 'split' : null);
  useEffect(() => {
    // Asked once: a reload of the page must not ask the AI again.
    if (fromInbox) window.history.replaceState(null, '', window.location.pathname);
  }, [fromInbox]);
  const [sharing, setSharing] = useState(false);
  const doc = useAsync((signal) => get<DocumentDetail>(`/api/documents/${id}`, signal), [id]);
  useLiveEvents((e) => {
    if ('id' in e && e.id === id && e.type !== 'document.deleted') void doc.reload();
  });
  // While going through a list: never the document from before under the number of the next one.
  const d = doc.data?.id === id ? doc.data : null;
  const canEdit = d?.role !== 'viewer';

  const analyse = async (ocr = false) => {
    try {
      await post('/api/documents/bulk', { ids: [id], action: ocr ? 'ocr' : 'analyze' });
      toast.success(ocr ? t('Queued for OCR and analysis') : t('Queued for analysis'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const remove = async () => {
    const trash = archive?.capabilities.trash;
    const message =
      trash === 'native'
        ? t('It goes to the trash and can be restored there.')
        : trash === 'external'
          ? t('It goes to the trash of {archive} and can be restored there (menu: Trash).', {
              archive: archive?.label ?? t('the archive'),
            })
          : t('It is deleted in {archive}.', { archive: archive?.label ?? t('the archive') });
    if (!(await confirm({ title: t('Delete this document?'), message, confirmLabel: t('Delete'), danger: true }))) return;
    try {
      await del(`/api/documents/${id}`);
      toast.success(t('Deleted'));
      navigate('/documents');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (doc.error)
    return (
      <Page>
        <div className="mb-4 empty:hidden">
          <DocumentPager id={id} />
        </div>
        <Alert tone="danger">{doc.error}</Alert>
      </Page>
    );

  return (
    <Page wide>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="mb-1 flex min-h-8 items-center gap-4">
            <button
              type="button"
              onClick={() => (window.history.length > 1 ? window.history.back() : navigate('/documents'))}
              className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
            >
              <ArrowLeft className="size-4" /> {t('Documents')}
            </button>
            <DocumentPager id={id} />
          </div>
          {d ? (
            <>
              <h1 className="text-xl font-semibold tracking-tight break-words text-fg">{d.title}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                <span>#{d.id}</span>
                <span>{formatDate(d.created)}</span>
                {d.correspondent && <span>{meta.correspondentName(d.correspondent)}</span>}
                {d.page_count ? (
                  <span>{d.page_count === 1 ? t('{n} page', { n: d.page_count }) : t('{n} pages', { n: d.page_count })}</span>
                ) : null}
                <span className="inline-flex items-center gap-1">
                  <StatusIcon status={d.status ?? null} />
                </span>
              </div>
            </>
          ) : (
            <Skeleton className="h-8 w-80" />
          )}
        </div>
        {d && (
          <div className="flex flex-wrap gap-2">
            {archive?.capabilities.externalLink && (
              <LinkButton href={d.url} variant="ghost" icon={<ExternalLink className="size-4" />}>
                {archive.label}
              </LinkButton>
            )}
            <LinkButton
              href={`/api/documents/${id}/file?original=true&inline=false`}
              variant="ghost"
              icon={<Download className="size-4" />}
            >
              {t('Download')}
            </LinkButton>
            {canEdit && archive?.shareLinks && d.library_id != null && (
              <Button variant="ghost" icon={<Share2 className="size-4" />} onClick={() => setSharing(true)}>
                {t('Share')}
              </Button>
            )}
            {canEdit && (
              <Button variant="ghost" icon={<Sparkles className="size-4" />} onClick={() => analyse(false)}>
                {t('Analyse again')}
              </Button>
            )}
            {canEdit && session?.user?.role === 'admin' && (
              <Button variant="ghost" icon={<ScanText className="size-4" />} onClick={() => analyse(true)}>
                OCR
              </Button>
            )}
            {canEdit && editablePdf(d) && (
              <Button variant="ghost" icon={<Files className="size-4" />} onClick={() => setPdfEdit('pages')}>
                {t('Edit pages')}
              </Button>
            )}
            {canEdit && editablePdf(d) && (d.page_count ?? 1) > 1 && (
              <Button variant="ghost" icon={<Scissors className="size-4" />} onClick={() => setPdfEdit('split')}>
                {t('Split')}
              </Button>
            )}
            {canEdit && (
              <Button variant="ghost" icon={<Play className="size-4" />} onClick={() => setRunWorkflow(true)}>
                {t('Workflow')}
              </Button>
            )}
            {canEdit && (
              <Button variant="destructive" icon={<Trash2 className="size-4" />} onClick={remove}>
                {t('Delete')}
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="h-[70vh] overflow-hidden rounded-2xl border border-border shadow-card lg:sticky lg:top-6 lg:h-[calc(100vh-8rem)]">
          {d ? <Viewer doc={d} /> : <Skeleton className="h-full" />}
        </div>
        <Card bodyClassName="p-5">
          <Tabs
            id="document"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'details', label: t('Details') },
              { id: 'text', label: t('Text') },
              ...(archive?.capabilities.fileVersions
                ? [
                    {
                      id: 'versions' as const,
                      label:
                        d?.current_version && d.current_version > 1
                          ? t('Versions ({n})', { n: d.current_version })
                          : t('Versions'),
                    },
                  ]
                : []),
              ...(d?.library_id != null
                ? [{ id: 'notes' as const, label: d.note_count ? t('Notes ({n})', { n: d.note_count }) : t('Notes') }]
                : []),
              { id: 'activity', label: t('Activity') },
              { id: 'chat', label: t('Chat'), icon: <MessageSquareText className="size-4" /> },
            ]}
          />
          <div className="mt-5" {...tabPanelProps('document', tab)}>
            {!d ? (
              <Skeleton className="h-64" />
            ) : tab === 'details' ? (
              <DetailsForm doc={d} meta={meta} onSaved={(n) => doc.setData((now) => (now && now.id !== n.id ? now : n))} />
            ) : tab === 'text' ? (
              d.content ? (
                <Textarea
                  readOnly
                  value={d.content}
                  className="h-[55vh] font-mono text-xs leading-relaxed"
                  aria-label={t('Text of the document')}
                />
              ) : (
                <EmptyState icon={<FileText className="size-6" />} title={t('No text yet')}>
                  {t('The text is extracted when the document is read (text layer or OCR).')}
                </EmptyState>
              )
            ) : tab === 'versions' ? (
              <VersionsPanel
                docId={id}
                canEdit={canEdit}
                isOwner={d.role === 'owner' || (!d.role && session?.user?.role === 'admin')}
                revision={d.modified}
                onChanged={() => void doc.reload()}
              />
            ) : tab === 'notes' ? (
              <NotesPanel docId={id} canEdit={canEdit} revision={d.modified} onChanged={() => void doc.reload()} />
            ) : tab === 'activity' ? (
              <ActivityList docId={id} version={d.modified} onChanged={() => void doc.reload()} />
            ) : (
              <DocChat docId={id} />
            )}
          </div>
        </Card>
      </div>
      {runWorkflow && <RunWorkflowModal documentIds={[id]} onClose={() => setRunWorkflow(false)} />}
      {sharing && d && <ShareModal doc={d} onClose={() => setSharing(false)} />}
      {pdfEdit === 'pages' && d && <PageEditorModal doc={d} onClose={() => setPdfEdit(null)} onSaved={() => void doc.reload()} />}
      {pdfEdit === 'split' && d && canEdit && editablePdf(d) && (
        <SplitModal
          doc={d}
          autoSuggest={fromInbox && Boolean(d.stack)}
          onClose={() => setPdfEdit(null)}
          onDone={(ids) => {
            setPdfEdit(null);
            navigate(fromInbox ? '/inbox' : `/documents/${ids[0]}`);
          }}
        />
      )}
    </Page>
  );
}
