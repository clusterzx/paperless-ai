/**
 * Credentials of the step "Send an HTTP request" (Settings → Notifications): stored encrypted on
 * the server; the secret is entered here once and never shown again.
 */
import { useState } from 'react';
import { KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import { CREDENTIAL_KINDS, type CredentialKind, type WorkflowCredential, type WorkflowCredentialInput } from '@shared/workflows';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  Select,
  Skeleton,
  useConfirm,
  useToast,
} from './ui';
import { CREDENTIAL_KIND_LABELS } from './workflowForms';
import { del, errorMessage, get, post, put } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { t } from '../lib/i18n';

function CredentialModal({
  current,
  onClose,
  onSaved,
}: {
  current: WorkflowCredential | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<WorkflowCredentialInput>({
    name: current?.name ?? '',
    kind: current?.kind ?? 'bearer',
    field: current?.field ?? '',
    username: current?.username ?? '',
    secret: '',
  });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const body = { ...form, secret: form.secret || undefined };
      if (current) await put(`/api/workflows/credentials/${current.id}`, body);
      else await post('/api/workflows/credentials', body);
      toast.success(t('Credential saved'));
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={current ? t('Change “{name}”', { name: current.name }) : t('New credential')}
      footer={
        <>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!form.name.trim() || (!current && !form.secret)}
            onClick={() => void save()}
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('Name')}>
          <Input
            value={form.name}
            maxLength={100}
            placeholder={t('e.g. ERP, Home Assistant')}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field label={t('How it is sent')}>
          <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as CredentialKind })}>
            {CREDENTIAL_KINDS.map((k) => (
              <option key={k} value={k}>
                {CREDENTIAL_KIND_LABELS[k]}
              </option>
            ))}
          </Select>
        </Field>
        {(form.kind === 'header' || form.kind === 'query') && (
          <Field label={form.kind === 'header' ? t('Header name') : t('Parameter name')}>
            <Input
              value={form.field ?? ''}
              placeholder={form.kind === 'header' ? 'X-Api-Key' : 'api_key'}
              onChange={(e) => setForm({ ...form, field: e.target.value })}
            />
          </Field>
        )}
        {form.kind === 'basic' && (
          <Field label={t('User name')}>
            <Input
              value={form.username ?? ''}
              autoComplete="off"
              onChange={(e) => setForm({ ...form, username: e.target.value })}
            />
          </Field>
        )}
        <Field
          label={form.kind === 'basic' ? t('Password') : t('Token or key')}
          hint={current ? t('Leave empty to keep the stored one.') : t('Stored encrypted; it is not shown again.')}
        >
          <Input
            type="password"
            autoComplete="new-password"
            value={form.secret ?? ''}
            placeholder={current ? '••••••' : ''}
            onChange={(e) => setForm({ ...form, secret: e.target.value })}
          />
        </Field>
      </div>
    </Modal>
  );
}

export function WorkflowCredentialsCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const list = useAsync((signal) => get<WorkflowCredential[]>('/api/workflows/credentials', signal), []);
  const [editing, setEditing] = useState<WorkflowCredential | 'new' | null>(null);
  const remove = async (c: WorkflowCredential) => {
    if (
      !(await confirm({
        title: t('Delete “{name}”?', { name: c.name }),
        message: t('Workflows cannot use it any more.'),
        confirmLabel: t('Delete'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/workflows/credentials/${c.id}`);
      await list.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Card
      title={t('Workflows: credentials')}
      icon={<KeyRound className="size-4" />}
      actions={
        <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setEditing('new')}>
          {t('Add')}
        </Button>
      }
    >
      <p className="mb-3 text-sm text-muted">
        {t(
          'Tokens and passwords for the step “Send an HTTP request”. They are stored encrypted; workflows, tests and the run log never show them.',
        )}
      </p>
      {list.error && <Alert tone="danger">{list.error}</Alert>}
      {!list.data ? (
        <Skeleton className="h-16" />
      ) : list.data.length === 0 ? (
        <EmptyState icon={<KeyRound className="size-6" />} title={t('No credential yet')} />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {list.data.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-fg">{c.name}</span>
                  <Badge>{CREDENTIAL_KIND_LABELS[c.kind]}</Badge>
                  {c.field && <span className="font-mono text-xs text-faint">{c.field}</span>}
                  {c.username && <span className="text-xs text-faint">{c.username}</span>}
                  {!c.readable && (
                    <Badge tone="danger" title={t('The instance secret changed: enter the secret again.')}>
                      {t('cannot be read')}
                    </Badge>
                  )}
                </div>
                <div className="text-xs text-faint">
                  {c.usedBy.length ? t('Used by {names}', { names: c.usedBy.map((w) => w.name).join(', ') }) : t('Not used yet')}
                </div>
              </div>
              <IconButton label={t('Change {name}', { name: c.name })} onClick={() => setEditing(c)}>
                <Pencil className="size-3.5" />
              </IconButton>
              <IconButton
                label={t('Delete {name}', { name: c.name })}
                disabled={c.usedBy.length > 0}
                onClick={() => void remove(c)}
              >
                <Trash2 className="size-3.5" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <CredentialModal
          current={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void list.reload();
          }}
        />
      )}
    </Card>
  );
}
