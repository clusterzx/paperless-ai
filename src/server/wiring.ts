/**
 * Connects the services through the document event bus. Used by the server (index.ts) and the test
 * harness, so both run with the same reactions to document changes.
 */
import type { AppContext } from './context.js';
import type { RagService } from './rag/service.js';
import type { OcrService } from './ocr/service.js';
import { STACK_REASON, type ProcessingEngine } from './processing/engine.js';
import { rulePrompt } from './processing/promptRules.js';

/** Text of a library prompt given by id or name (intake hint). */
function promptText(ctx: AppContext, prompt: number | string): string | undefined {
  return rulePrompt(ctx, { prompt })?.prompt;
}
import { logger } from './logger.js';

const log = logger.child({ module: 'events' });

export interface WiredServices {
  rag: RagService;
  ocr: OcrService;
  engine?: ProcessingEngine;
}

/** Fields of a change that the OCR page shows and filters by (a move to another library changes the ids). */
const META_FIELDS = new Set(['tags', 'correspondent', 'document_type', 'library_id']);

/** Subscribe the services to document events. Returns the unsubscribe function. */
export function wireDocumentEvents(ctx: AppContext, { rag, ocr, engine }: WiredServices): () => void {
  ocr.onTextChanged = (id) => rag.invalidate(id);
  // Documents the AI is still to analyse are indexed afterwards, once (#1096): when the queue is idle.
  const onIdle = () => rag.requestSync();
  if (engine) {
    rag.pendingProcessing = () => engine.pendingDocuments();
    engine.on('idle', onIdle);
  }
  const off = ctx.events.on((e) => {
    switch (e.type) {
      case 'document.deleted':
      case 'document.purged':
        // Gone from the archive: out of the search index and the calendar right away.
        rag.invalidate(e.id);
        ctx.repos.calendar.removeDocument(e.id);
        // Paperless-ngx keeps deleted documents in its own trash, which Paperless-AI does not see:
        // forget the processing state now (the next scan would do it), so the statistics do not count
        // more processed documents than there are. The built-in archive leaves trashed ones out itself.
        if (e.type === 'document.deleted' && ctx.archiveMode() !== 'builtin') ctx.repos.documents.reset([e.id]);
        break;
      case 'document.added':
        // Marked before its OCR: after a restart meanwhile, the scan must not analyse the whole stack.
        if (e.stack) ctx.repos.documents.markSkipped(e.id, null, STACK_REASON, null);
        // New documents of the built-in archive go straight into the processing queue (OCR when
        // needed, then the AI analysis) – no waiting for the next scan.
        if (engine && e.source !== 'scan' && e.source !== 'webhook' && ctx.archiveMode() === 'builtin') {
          const prompt = e.prompt !== undefined ? promptText(ctx, e.prompt) : undefined;
          const c = e.context ?? {};
          engine.enqueue(e.id, {
            source: 'ingest',
            analyze: !e.skipAnalysis && !e.stack,
            unread: e.unread,
            prompt,
            intake: { channel: e.source, mailFrom: c.mail_from, mailSubject: c.mail_subject, folder: c.folder, filename: c.filename },
          });
        }
        rag.requestSync();
        break;
      case 'document.version_added':
        if (engine && ctx.archiveMode() === 'builtin') {
          const lib = e.libraryId != null ? ctx.repos.libraries.get(e.libraryId) : undefined;
          engine.enqueue(e.id, { source: 'ingest', force: true, analyze: Boolean(lib?.settings.reanalyzeOnNewVersion), unread: e.unread });
        }
        rag.requestSync();
        break;
      case 'document.restored':
        rag.requestSync();
        break;
      case 'document.updated':
        // AI changes are indexed when the queue is idle; user and workflow changes right away.
        if (e.origin.actor !== 'ai') rag.requestSync();
        // The OCR page filters by correspondent, type and tags (#1124).
        if (e.fields.some((f) => META_FIELDS.has(f))) ocr.refreshMetadata(e.id);
        break;
      default:
        break;
    }
    log.debug({ event: e.type, id: e.id }, 'Document event');
  });
  return () => {
    off();
    engine?.off('idle', onIdle);
  };
}
