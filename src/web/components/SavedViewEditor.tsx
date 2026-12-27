/**
 * Rename a saved view, take it out of the sidebar or delete it (#1171): a small pencil at each own
 * view, in the sidebar and above the list of documents. Views others share are theirs to change.
 */
import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { SavedView } from '@shared/api';
import { del, errorMessage, patch } from '../lib/api';
import { cn } from '../lib/format';
import { t } from '../lib/i18n';
import { Button, Field, Input, Modal, Switch, useConfirm, useToast } from './ui';

/** The sidebar and the documents page load the views again on this event. */
export const SAVED_VIEWS_CHANGED = 'saved-views-changed';
export const savedViewsChanged = () => window.dispatchEvent(new Event(SAVED_VIEWS_CHANGED));

export function EditViewButton({ view, className }: { view: SavedView; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!view.own) return null;
  const label = t('Edit the view {name}', { name: view.name });
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={() => setOpen(true)}
        className={cn(
          'inline-flex size-6 shrink-0 items-center justify-center rounded-lg text-faint transition hover:bg-surface-3/70 hover:text-fg',
          className,
        )}
      >
        <Pencil className="size-3.5" />
      </button>
      {open && <SavedViewEditor view={view} onClose={() => setOpen(false)} />}
    </>
  );
}

function SavedViewEditor({ view, onClose }: { view: SavedView; onClose: () => void }) {
  const [name, setName] = useState(view.name);
  const [inNavigation, setInNavigation] = useState(view.inNavigation);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(done);
      onClose();
      savedViewsChanged();
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(false);
    }
  };
  const save = () => {
    if (!name.trim() || busy) return;
    void run(() => patch(`/api/saved-views/${view.id}`, { name: name.trim(), inNavigation }), t('View saved'));
  };
  const remove = async () => {
    const yes = await confirm({
      title: t('Delete the view “{name}”?', { name: view.name }),
      message: t('Only the view goes, the documents stay as they are.'),
      confirmLabel: t('Delete'),
      danger: true,
    });
    if (yes) await run(() => del(`/api/saved-views/${view.id}`), t('View deleted'));
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t('Edit view')}
      size="sm"
      footer={
        <>
          <Button variant="danger" className="mr-auto" disabled={busy} onClick={() => void remove()}>
            {t('Delete')}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !name.trim()} onClick={save}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field label={t('Name')}>
          <Input value={name} maxLength={100} autoFocus onChange={(e) => setName(e.target.value)} />
        </Field>
        <Switch label={t('Show in the sidebar')} checked={inNavigation} onChange={setInNavigation} />
      </form>
    </Modal>
  );
}
