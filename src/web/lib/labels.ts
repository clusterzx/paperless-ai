/**
 * Names of status values and channels the server sends as codes (intake, workflow runs, analyses)
 * in the language of the interface. Unknown codes are shown as they are.
 */
import { t } from './i18n';

const STATUS: Record<string, string> = {
  // intake
  stored: t('stored'),
  forwarded: t('forwarded'),
  duplicate: t('duplicate'),
  rejected: t('rejected'),
  failed: t('failed'),
  pending: t('pending'),
  queued: t('queued'),
  // workflow runs and steps
  succeeded: t('succeeded'),
  skipped: t('skipped'),
  not_matched: t('not matched'),
  matched: t('matched'),
  running: t('running'),
  done: t('done'),
  planned: t('planned'),
};

const SOURCE: Record<string, string> = {
  upload: t('upload'),
  api: t('API'),
  folder: t('watch folder'),
  mail: t('e-mail'),
  webdav: t('WebDAV'),
  import: t('import'),
  share: t('shared from an app'),
  scan: t('scan'),
  webhook: t('webhook'),
  manual: t('manual'),
  ocr: t('OCR'),
  ingest: t('intake'),
  workflow: t('workflow'),
};

/** A status code (stored, failed, not_matched …) as a word. */
export const statusLabel = (code: string): string => STATUS[code] ?? code.replace(/_/g, ' ');

/** Where a document or an analysis came from (upload, folder, mail, scan, webhook …). */
export const sourceLabel = (code: string): string => SOURCE[code] ?? code;
