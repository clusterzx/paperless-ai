/**
 * Settings → Archive & connection → Folder view: the documents also as files in readable folders (hardlinks to
 * the stored files), named by a template – and the storage paths that give documents a template
 * of their own.
 */
import { useEffect, useState } from 'react';
import { FolderTree, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, IconButton, Input, Modal, Select, Switch, useConfirm, useToast } from './ui';
import type { Config, Locked } from './settingsForms';
import type { FolderViewPreview, FolderViewStatus, LibraryInfo, StoragePathInfo } from '@shared/api';
import { del, errorMessage, get, patch, post } from '../lib/api';
import { useAsync, useDebounced } from '../lib/hooks';
import { formatDate, formatNumber } from '../lib/format';
import { t, tr } from '../lib/i18n';

const VARIABLES = [
  'title',
  'correspondent',
  'document_type',
  'library',
  'storage_path',
  'tag_list',
  'owner_username',
  'original_name',
  'asn',
  'created_year',
  'created_month',
  'created_month_name',
  'created_day',
  'created',
  'added_year',
  'added_month',
  'added_day',
];

export function FolderViewCard({
  draft,
  set,
  locked,
  dirty,
}: {
  draft: Config;
  set: (path: string, value: unknown) => void;
  locked: Locked;
  dirty: boolean;
}) {
  const toast = useToast();
  const fv = draft.archive.builtin.folderView;
  const status = useAsync((signal) => get<FolderViewStatus>('/api/archive/folder-view', signal), []);
  const query = useDebounced(JSON.stringify({ template: fv.template, files: fv.files, dir: fv.dir }), 400);
  const [preview, setPreview] = useState<FolderViewPreview | null>(null);
  useEffect(() => {
    if (!fv.enabled) return;
    let stale = false;
    post<FolderViewPreview>('/api/archive/folder-view/preview', JSON.parse(query))
      .then((p) => !stale && setPreview(p))
      .catch(() => !stale && setPreview(null));
    return () => {
      stale = true;
    };
  }, [query, fv.enabled]);
  // Saved settings are applied in the background: show the state again a moment later.
  useEffect(() => {
    if (dirty) return;
    const timer = setTimeout(() => void status.reload(), 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);
  const [rebuilding, setRebuilding] = useState(false);
  const rebuild = async () => {
    setRebuilding(true);
    try {
      await post<FolderViewStatus>('/api/archive/folder-view/rebuild');
      await status.reload();
      toast.success(t('The folder view is up to date'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRebuilding(false);
    }
  };
  const s = status.data;
  return (
    <Card
      title={t('Folder view')}
      icon={<FolderTree className="size-4" />}
      actions={
        fv.enabled && !dirty ? (
          <Button size="sm" icon={<RefreshCw className="size-4" />} loading={rebuilding} onClick={() => void rebuild()}>
            {t('Update now')}
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <Switch
          checked={fv.enabled}
          disabled={Boolean(locked['archive.builtin.folderView.enabled'])}
          onChange={(v) => set('archive.builtin.folderView.enabled', v)}
          label={t('Keep a folder view')}
          description={t(
            'Files are linked, not copied (hardlinks: no extra space) and read-only. On another disk they are copied. Changes of titles, correspondents … move them.',
          )}
        />
        {fv.enabled && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t('Folder')}
                hint={t(
                  'A path on the server (in Docker: inside the container). Empty: data/folders – on the same disk as the files, so they are linked.',
                )}
                locked={locked['archive.builtin.folderView.dir']}
              >
                <Input
                  value={fv.dir}
                  placeholder={s?.dir ?? 'data/folders'}
                  disabled={Boolean(locked['archive.builtin.folderView.dir'])}
                  onChange={(e) => set('archive.builtin.folderView.dir', e.target.value)}
                />
              </Field>
              <Field label={t('Files')}>
                <Select value={fv.files} onChange={(e) => set('archive.builtin.folderView.files', e.target.value)}>
                  <option value="shown">{t('As shown – the archived PDF where there is one')}</option>
                  <option value="original">{t('The original files')}</option>
                </Select>
              </Field>
            </div>
            <Field
              label={t('Template')}
              hint={
                <>
                  {t('As Paperless-ngx (PAPERLESS_FILENAME_FORMAT): “/” makes folders, the extension is added. Placeholders:')}
                  {/* One chip per placeholder: never broken inside the braces. */}
                  <span className="mt-1.5 flex flex-wrap gap-1">
                    {[...VARIABLES.map((v) => `{{ ${v} }}`), "{{ custom_fields | get_cf_value('Name') }}"].map((p) => (
                      <code key={p} className="rounded-md bg-surface-3 px-1.5 py-0.5 font-mono text-[11.5px] leading-snug whitespace-nowrap">
                        {p}
                      </code>
                    ))}
                  </span>
                </>
              }
              locked={locked['archive.builtin.folderView.template']}
            >
              <Input
                value={fv.template}
                disabled={Boolean(locked['archive.builtin.folderView.template'])}
                onChange={(e) => set('archive.builtin.folderView.template', e.target.value)}
                className="font-mono text-sm"
              />
            </Field>
            {preview?.problem && <Alert tone="danger">{preview.problem}</Alert>}
            {preview && !preview.problem && preview.examples.length > 0 && (
              <div className="rounded-xl bg-surface-2 p-3">
                <div className="mb-1.5 text-xs font-medium text-muted">{t('Example – the newest documents')}</div>
                <ul className="space-y-1 font-mono text-xs">
                  {preview.examples.map((e) => (
                    <li key={e.id} className="truncate" title={e.path}>
                      {e.path}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {s && !dirty && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                {s.problem ? (
                  <Badge tone="danger">{t('not written')}</Badge>
                ) : (
                  <Badge tone="success">{t('{n} file(s)', { n: formatNumber(s.files) })}</Badge>
                )}
                {s.copies > 0 && <Badge tone="warn">{t('{n} copied (other disk)', { n: formatNumber(s.copies) })}</Badge>}
                <span>{tr('in {dir}', { dir: <code>{s.dir}</code> })}</span>
                {s.lastRun && <span>· {t('checked {date}', { date: formatDate(s.lastRun, true) })}</span>}
              </div>
            )}
            {s?.problem && !dirty && <Alert tone="danger">{s.problem}</Alert>}
            {s?.lastError && !s.problem && !dirty && <Alert tone="danger">{s.lastError}</Alert>}
            <StoragePaths />
          </>
        )}
      </div>
    </Card>
  );
}

/** Storage paths: a template of their own for the documents they are set on (document page, workflows). */
function StoragePaths() {
  const toast = useToast();
  const confirm = useConfirm();
  const list = useAsync((signal) => get<StoragePathInfo[]>('/api/storage-paths', signal), []);
  const libraries = useAsync((signal) => get<LibraryInfo[]>('/api/libraries', signal), []);
  const [editing, setEditing] = useState<StoragePathInfo | 'new' | null>(null);
  const libName = (id: number) => libraries.data?.find((l) => l.id === id)?.name ?? `#${id}`;
  const remove = async (sp: StoragePathInfo) => {
    if (
      !(await confirm({
        title: t('Delete the storage path “{name}”?', { name: sp.name }),
        message: t('{n} document(s) use it – they go back to the template of the folder view.', { n: sp.documentCount }),
        confirmLabel: t('Delete'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/storage-paths/${sp.id}`);
      await list.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <div className="border-t border-border pt-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">{t('Storage paths')}</div>
          <div className="text-xs text-muted">
            {t(
              'Optional: a template of their own for some documents, e.g. “Taxes/{year}/{title}”. All others follow the template above. Set them on the document page, for several documents in the document list (selection bar) or with a workflow.',
              {
                year: '{{ created_year }}',
                title: '{{ title }}',
              },
            )}
          </div>
        </div>
        <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setEditing('new')}>
          {t('Add')}
        </Button>
      </div>
      {list.data && list.data.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {list.data.map((sp) => (
            <li key={sp.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {sp.name}{' '}
                  <span className="text-xs font-normal text-muted">
                    · {libName(sp.libraryId)} · {t('{n} document(s)', { n: formatNumber(sp.documentCount) })}
                  </span>
                </div>
                <div className="truncate font-mono text-xs text-muted">
                  {sp.template || t('(the template of the folder view)')}
                </div>
              </div>
              <IconButton label={t('Edit {name}', { name: sp.name })} onClick={() => setEditing(sp)}>
                <Pencil className="size-4" />
              </IconButton>
              <IconButton danger label={t('Delete {name}', { name: sp.name })} onClick={() => void remove(sp)}>
                <Trash2 className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-xs text-faint">{t('No storage paths yet.')}</div>
      )}
      {editing && (
        <StoragePathModal
          item={editing === 'new' ? null : editing}
          libraries={libraries.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void list.reload();
          }}
        />
      )}
    </div>
  );
}

function StoragePathModal({
  item,
  libraries,
  onClose,
  onSaved,
}: {
  item: StoragePathInfo | null;
  libraries: LibraryInfo[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const owned = libraries.filter((l) => l.role === 'owner');
  const [name, setName] = useState(item?.name ?? '');
  const [template, setTemplate] = useState(item?.template ?? '');
  const [libraryId, setLibraryId] = useState(item?.libraryId ?? owned[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      if (item) await patch(`/api/storage-paths/${item.id}`, { name, template });
      else await post('/api/storage-paths', { libraryId, name, template });
      toast.success(t('Storage path saved'));
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={item ? t('Edit “{name}”', { name: item.name }) : t('New storage path')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim() || (!item && !libraryId)} onClick={() => void save()}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!item && (
          <Field label={t('Library')}>
            <Select value={libraryId} onChange={(e) => setLibraryId(Number(e.target.value))}>
              {owned.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={t('Name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label={t('Template')}
          hint={t('Empty: the template of the folder view. The same placeholders, e.g. Taxes/{year}/{correspondent} – {title}.', {
            year: '{{ created_year }}',
            correspondent: '{{ correspondent }}',
            title: '{{ title }}',
          })}
        >
          <Input value={template} onChange={(e) => setTemplate(e.target.value)} className="font-mono text-sm" />
        </Field>
      </div>
    </Modal>
  );
}
