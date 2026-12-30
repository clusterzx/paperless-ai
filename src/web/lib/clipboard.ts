/**
 * Copy text. Browsers offer `navigator.clipboard` only on HTTPS and localhost; an instance opened as
 * http://<address in the home network> has to copy through a selected field instead.
 * Rejects when neither way works.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  // Inside an open dialog, so that the focus does not leave it.
  (before?.closest('[role="dialog"]') ?? document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    // Safari on iOS selects nothing with select() alone in some versions.
    field.setSelectionRange(0, text.length);
    if (!document.execCommand('copy')) throw new Error('Copying is not possible');
  } finally {
    field.remove();
    before?.focus({ preventScroll: true });
  }
}
