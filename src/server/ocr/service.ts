/**
 * OCR service: decides when a document needs OCR, reads it with PaddleOCR,
 * stores the result, optionally writes the text back to Paperless (with
 * undo) and keeps the text quality of all documents up to date for the OCR
 * page.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { OcrStatus } from '../../shared/api.js';
import { effectiveOcrModel, OCR_QUALITY_PRESETS, type OcrModelChoice, type OcrRelease } from '../../shared/ocr.js';
import type { AppConfig } from '../config/schema.js';
import type { AppContext } from '../context.js';
import type { OcrAssessment, OcrDocumentMeta } from '../db/ocrRepo.js';
import { logger } from '../logger.js';
import type { ArchiveDocument } from '../backend/types.js';
import { describeError } from '../util/http.js';
import { UserError } from '../util/errors.js';
import { assessText } from './quality.js';
import type { PipelineOptions } from './pipeline.js';
import { isPdf } from './render.js';
import { ocrAvailable, OcrWorkerEngine, type OcrEngine, type OcrProgress, type OcrResult } from './runner.js';
import { kindOf } from '../../shared/fileTypes.js';
import { LocalBackend } from '../archive/backend.js';
import { editPages, pageCount } from '../archive/pdfEdit.js';
import { makeSearchablePdf } from './searchablePdf.js';
import { sharedOllamaContext, VisionOcrEngine } from './vision.js';
import { VisionPageStore } from './visionPages.js';

const log = logger.child({ module: 'ocr' });

/** Correspondent, type and tags of a document for the OCR page. */
function metaOf(doc: Pick<ArchiveDocument, 'correspondent' | 'document_type' | 'tags'>): Omit<OcrDocumentMeta, 'id'> {
  return { correspondent: doc.correspondent ?? null, documentType: doc.document_type ?? null, tags: doc.tags ?? [] };
}

/** Text written by the OCR. */
const OCR_ORIGIN = { actor: 'system', ref: 'ocr' } as const;

/** Label of the Paperless-ngx version with the searchable PDF (at most 64 characters). */
export const OCR_VERSION_LABEL = 'OCR text layer (Paperless-AI)';

/** Documents whose content is fetched per request while assessing the archive. */
const ASSESS_BATCH = 100;
/** Re-assess the archive at most this often on its own. */
const ASSESS_INTERVAL_MS = 6 * 3_600_000;

export interface ReadResult {
  text: string;
  /** The OCR text scored better than the text Paperless had – only then it replaces it (and is analysed). */
  better: boolean;
  /** The document after the write-back (new `modified`), or the unchanged one. */
  doc: ArchiveDocument;
  result: OcrResult;
  writtenBack: boolean;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** `release` is read after every document, so changing the setting needs no restart of the OCR. */
export type EngineFactory = (options: PipelineOptions, release: () => OcrRelease) => OcrEngine;

export class OcrService {
  private engine: { key: string; engine: OcrEngine } | null = null;
  private available: boolean | null = null;
  /** The page rendering a vision model needs (sharp, PDFium) loads; null until checked. */
  private renderAvailable: boolean | null = null;
  private active: { documentId: number | null; title: string | null; page: number; pages: number } | null = null;
  private assessing: Promise<void> | null = null;
  private assessProgress = { done: 0, total: 0 };
  /** Documents whose correspondent, type or tags Paperless-AI changed: read again in one request (#1124). */
  private metaPending = new Set<number>();
  private metaTimer: NodeJS.Timeout | null = null;
  private assessError: string | null = null;
  /** Called when a document's text changed (the search index has to be updated). */
  onTextChanged: ((documentId: number) => void) | null = null;
  /** How often and how long to wait for Paperless-ngx to consume an uploaded version (tests shorten it). */
  versionWait = { intervalMs: 5_000, timeoutMs: 15 * 60_000 };
  /** Waits for consumed versions – ended by stop(). */
  private readonly watching = new Set<AbortController>();

  constructor(
    private readonly ctx: AppContext,
    private readonly engineFactory: EngineFactory = (o, release) => new OcrWorkerEngine(o, { release }),
  ) {
    this.visionPages = new VisionPageStore(path.join(ctx.dataDir, 'ocr-pages'));
    ctx.config.on('change', (next, prev) => {
      if (this.engineKey(next) !== this.engineKey(prev)) void this.disposeEngine();
    });
  }

  /** Pages a vision model read of documents that are not done yet (#1118). */
  private readonly visionPages: VisionPageStore;

  private get cfg(): AppConfig['ocr'] {
    return this.ctx.cfg.ocr;
  }

  async isAvailable(): Promise<boolean> {
    this.available ??= await ocrAvailable();
    return this.available;
  }

  /** What reads the documents: PaddleOCR, or the vision model of the settings (#1055). */
  private documentEngine(documentId: number): OcrEngine {
    if (this.cfg.engine !== 'vision') return this.getEngine();
    const vision = this.cfg.vision;
    return new VisionOcrEngine(vision, sharedOllamaContext(this.ctx.cfg.ai, vision), this.visionPages, (usage, durationMs) =>
      this.ctx.recordUsage('ocr', { usage, model: vision.model.trim(), durationMs }, documentId),
    );
  }

  /** The documents can be read: a vision model only needs the page rendering (PDFium, sharp), not the OCR models. */
  async canRead(): Promise<boolean> {
    if (this.cfg.engine !== 'vision') return this.isAvailable();
    try {
      await Promise.all([import('sharp'), import('@hyzyla/pdfium')]);
      this.renderAvailable = true;
    } catch {
      this.renderAvailable = false;
    }
    return this.renderAvailable;
  }

  /** What is missing when the documents cannot be read, for the messages. */
  private missingLibraries(): string {
    return this.cfg.engine === 'vision' ? 'sharp or @hyzyla/pdfium' : 'onnxruntime-node, sharp or @hyzyla/pdfium';
  }

  private engineKey(cfg: AppConfig): string {
    const o = cfg.ocr;
    return JSON.stringify([o.language, o.quality, o.device, o.threads, o.autoRotate, o.modelVersion, o.modelSize]);
  }

  private pipelineOptions(): PipelineOptions {
    const o = this.cfg;
    const preset = OCR_QUALITY_PRESETS[o.quality];
    const model = this.model();
    return {
      cacheDir: path.join(this.ctx.dataDir, 'models'),
      language: o.language,
      detector: preset.detector,
      ...(model.version === 'v6' && model.size ? { v6: model.size } : {}),
      device: o.device,
      threads: o.threads,
      detMaxSide: preset.detMaxSide,
      pageOrientation: o.autoRotate,
      textlineOrientation: true,
      minScore: 0.5,
      // The large variants keep many times the memory of a page in ONNX Runtime's arena (measured for
      // 7 pages: "accurate" 4.5 instead of 2.9 GB, PP-OCRv6 medium 2.5 instead of 1.3 GB). Without it
      // they are about a fifth slower, but fit on small servers and give the memory back after each page.
      memoryArena: !(o.quality === 'accurate' || (model.version === 'v6' && model.size === 'medium')),
    };
  }

  /** The model that is really used (PP-OCRv6 falls back to v5 for languages it cannot read). */
  model(): OcrModelChoice {
    const o = this.cfg;
    return effectiveOcrModel(o.modelVersion, o.modelSize, o.language);
  }

  private getEngine(): OcrEngine {
    const key = this.engineKey(this.ctx.cfg);
    if (this.engine?.key !== key) {
      void this.engine?.engine.dispose();
      this.engine = { key, engine: this.engineFactory(this.pipelineOptions(), () => this.cfg.release) };
    }
    return this.engine.engine;
  }

  private async disposeEngine(): Promise<void> {
    const e = this.engine;
    this.engine = null;
    await e?.engine.dispose();
  }

  async stop(): Promise<void> {
    if (this.metaTimer) clearTimeout(this.metaTimer);
    this.metaTimer = null;
    for (const w of this.watching) w.abort();
    await this.disposeEngine();
  }

  // ------------------------------------------------------------ decisions

  /** Text quality of a document as Paperless delivers it (also stored for the OCR page). */
  assess(doc: ArchiveDocument): OcrAssessment {
    const quality = assessText(doc.content, doc.page_count, this.cfg.poorBelow);
    const a: OcrAssessment = {
      id: doc.id,
      title: doc.title ?? '',
      modified: doc.modified ?? null,
      created: (doc.created_date ?? doc.created ?? null)?.slice(0, 10) ?? null,
      pages: doc.page_count ?? null,
      quality,
      ...metaOf(doc),
    };
    this.ctx.repos.ocr.saveAssessments([a]);
    return a;
  }

  /**
   * Paperless-AI changed the correspondent, type or tags of a document (bulk edit, document page,
   * review): the OCR page shows and filters by the new ones. Collected for a moment and read in one
   * request (#1124). Changes made in Paperless-ngx itself come with the next assessment.
   */
  refreshMetadata(id: number): void {
    this.metaPending.add(id);
    this.metaTimer ??= setTimeout(() => void this.flushMetadata(), 1500);
    this.metaTimer.unref?.();
  }

  async flushMetadata(): Promise<void> {
    if (this.metaTimer) clearTimeout(this.metaTimer);
    this.metaTimer = null;
    const pending = [...this.metaPending];
    this.metaPending.clear();
    try {
      // Only documents the OCR page lists; the others get theirs with their first assessment.
      const known = this.ctx.repos.ocr.assessedVersions();
      const ids = pending.filter((id) => known.has(id));
      for (let i = 0; i < ids.length; i += ASSESS_BATCH) {
        const docs = await this.ctx.backend().listDocuments({
          ids: ids.slice(i, i + ASSESS_BATCH),
          fields: ['id', 'correspondent', 'document_type', 'tags'],
          pageSize: ASSESS_BATCH,
        });
        this.ctx.repos.ocr.updateMeta(docs.map((d) => ({ id: d.id, ...metaOf(d) })));
      }
    } catch (err) {
      log.debug(`Could not read the metadata of ${pending.length} document(s) for the OCR page: ${describeError(err)}`);
    }
  }

  /** OCR text stored for exactly this version of the document (not written back, not reverted). */
  storedText(doc: ArchiveDocument): string | null {
    const r = this.ctx.repos.ocr.result(doc.id);
    if (!r || r.status !== 'done' || r.reverted_at || r.kept_original || !r.text) return null;
    if (r.written_back) return r.written_modified === (doc.modified ?? null) ? r.text : null;
    return r.source_modified === (doc.modified ?? null) ? r.text : null;
  }

  /**
   * Pages whose text got lost in an edit may be read without being asked (#1216): with the OCR
   * switched off only by the built-in one - a vision model is an AI and may cost money.
   */
  mayReadPages(): boolean {
    return this.cfg.enabled || this.cfg.engine !== 'vision';
  }

  /** Whether the automatic mode wants this document read before the AI analysis. */
  autoNeeded(doc: ArchiveDocument): boolean {
    const o = this.cfg;
    if (!o.enabled || o.mode === 'manual' || this.available === false) return false;
    // Text files and e-mails come with their text (OCR could only read a PDF made of it).
    if (['text', 'html', 'mail'].includes(kindOf(doc.mime_type) ?? '')) return false;
    // The newest Paperless-ngx version is the searchable PDF made of an OCR result: reading it again
    // would only read the own text (and add another version).
    const newest = doc.versions?.[0];
    if (newest && !newest.is_root && newest.version_label === OCR_VERSION_LABEL) return false;
    // Read by the OCR API server, e.g. for Paperless-ngx while it consumed the file: the text is the OCR text.
    if (doc.content && this.ctx.repos.ocr.isRemoteRead(doc.content)) return false;
    // Already read this version (e.g. a re-analysis after the write-back).
    const r = this.ctx.repos.ocr.result(doc.id);
    if (r?.status === 'done' && !r.reverted_at && [r.source_modified, r.written_modified].includes(doc.modified ?? null))
      return false;
    if (o.mode === 'always') return true;
    const level = this.assess(doc).quality.level;
    return level === 'missing' || (o.mode === 'poor' && level === 'poor');
  }

  // ------------------------------------------------------------ reading

  /** Download a file OCR can read: the original if it is a PDF or an image, else the archived PDF. */
  private async documentFile(id: number, signal?: AbortSignal): Promise<Uint8Array> {
    const backend = this.ctx.backend();
    const original = await backend.download(id, { original: true, signal });
    if (isPdf(original.data) || original.contentType.startsWith('image/')) return original.data;
    const archived = await backend.download(id, { original: false, signal });
    if (isPdf(archived.data)) return archived.data;
    throw new UserError(`OCR cannot read this file type (${original.contentType}) and there is no archived PDF of it`);
  }

  /** The text of each page of a file of a document as the OCR read it before; null or missing: not read yet. */
  pageTexts(documentId: number, bytes: Uint8Array): (string | null)[] {
    return this.ctx.repos.ocr.pageTexts(documentId, sha256(bytes));
  }

  /**
   * Read these pages (1 = first) of a PDF of a document with the engine of the settings. Their texts
   * are kept for the next time (`pageTexts`); the text of the document stays as it is.
   */
  async readPages(documentId: number, bytes: Uint8Array, pages: number[], signal?: AbortSignal): Promise<void> {
    if (!(await this.canRead())) throw new UserError(`OCR is not available in this installation (${this.missingLibraries()} missing)`);
    const all = pages.length === (await pageCount(bytes));
    const file = all ? bytes : await editPages(bytes, pages.map((page) => ({ page })));
    const result = await this.documentEngine(documentId).run(file, { dpi: OCR_QUALITY_PRESETS[this.cfg.quality].dpi, maxPages: 0 }, undefined, signal);
    const read = new Map(result.pages.slice(0, pages.length).map((p, i) => [pages[i] - 1, p.text]));
    this.ctx.repos.ocr.savePageTexts(documentId, sha256(bytes), read);
  }

  /** Read a document with the engine of the settings (PaddleOCR or a vision model). Writes the text back to Paperless when enabled. */
  async read(doc: ArchiveDocument, opts: { onProgress?: OcrProgress; signal?: AbortSignal } = {}): Promise<ReadResult> {
    if (!(await this.canRead())) throw new UserError(`OCR is not available in this installation (${this.missingLibraries()} missing)`);
    const repo = this.ctx.repos.ocr;
    const preset = OCR_QUALITY_PRESETS[this.cfg.quality];
    this.active = { documentId: doc.id, title: doc.title ?? null, page: 0, pages: 0 };
    try {
      const bytes = await this.documentFile(doc.id, opts.signal);
      const result = await this.documentEngine(doc.id).run(
        bytes,
        { dpi: preset.dpi, maxPages: this.cfg.maxPages },
        (page, pages) => {
          if (this.active) Object.assign(this.active, { page, pages });
          opts.onProgress?.(page, pages);
        },
        opts.signal,
      );
      const text = result.text;
      const chars = text.replace(/\s+/g, '').length;
      // Both texts are rated the same way (same page count). Only a better text replaces the one
      // Paperless has: a clean text layer of a digital PDF or well-read print stays untouched when
      // OCR – e.g. on handwriting – does no better. Never replace text with (almost) nothing.
      const pages = doc.page_count ?? result.totalPages;
      const before = assessText(doc.content, pages, this.cfg.poorBelow);
      const after = assessText(text, pages, this.cfg.poorBelow);
      const better = chars >= 20 && (before.level === 'missing' || after.score > before.score);
      repo.saveResult(doc.id, {
        text,
        chars,
        pages: result.pages.length,
        totalPages: result.totalPages,
        meanScore: result.meanScore,
        provider: result.provider,
        // What read it (#1124): the vision model, or the PaddleOCR model really used.
        model: this.cfg.engine === 'vision' ? this.cfg.vision.model.trim() || null : this.model().label,
        durationMs: result.durationMs,
        sourceModified: doc.modified ?? null,
        scoreBefore: before.score,
        scoreAfter: after.score,
        keptOriginal: !better,
      });
      // Stacks are only split in the built-in archive.
      if (this.ctx.archiveMode() === 'builtin')
        repo.savePageTexts(doc.id, sha256(bytes), new Map(result.pages.map((p, i) => [i, p.text])));
      const truncated =
        result.totalPages > result.pages.length ? ` (first ${result.pages.length} of ${result.totalPages} pages)` : '';
      log.info(
        `OCR of document ${doc.id}: ${result.pages.length} page(s)${truncated}, ${text.length} characters, ` +
          `${result.meanScore === null ? '' : `confidence ${(result.meanScore * 100).toFixed(0)} %, `}${(result.durationMs / 1000).toFixed(1)}s on ${result.provider.toUpperCase()}, ` +
          `text quality ${before.score} → ${after.score}${better ? '' : ' – not better, the existing text is kept'}`,
      );

      let current = doc;
      let writtenBack = false;
      // The built-in archive keeps the text itself: OCR text always replaces a worse one (with undo).
      if ((this.cfg.writeBack || this.ctx.archiveMode() === 'builtin') && better) {
        current = await this.ctx.backend().updateDocument(doc.id, { content: text }, OCR_ORIGIN);
        this.ctx.events.emit({
          type: 'document.updated',
          id: doc.id,
          fields: ['content'],
          origin: OCR_ORIGIN,
          libraryId: doc.library_id ?? null,
        });
        repo.markWrittenBack(doc.id, doc.content ?? '', current.modified ?? null);
        writtenBack = true;
        this.assess({ ...current, content: text });
      }
      if (better) this.onTextChanged?.(doc.id);
      // Only a text that is used goes into the PDF (a worse one would not help the search either),
      // and only one with the positions of its lines (not the text of a vision model).
      const placed = result.pages.some((p) => p.layout.lines.length > 0);
      if (better && this.cfg.searchablePdf && placed)
        await this.storeSearchablePdf(doc, bytes, result, writtenBack ? text : null);
      this.ctx.events.emitSignal({
        type: 'ocr.finished',
        id: doc.id,
        libraryId: doc.library_id ?? null,
        outcome: better ? 'improved' : 'kept',
        details: {
          scoreBefore: before.score,
          scoreAfter: after.score,
          chars,
          pages: result.pages.length,
          totalPages: result.totalPages,
          engine: this.cfg.engine,
          writtenBack,
        },
      });
      return { text, better, doc: current, result, writtenBack };
    } catch (err) {
      repo.saveFailure(doc.id, describeError(err), doc.modified ?? null);
      // A cancelled run (stop, shutdown) is no outcome.
      if (!opts.signal?.aborted) {
        this.ctx.events.emitSignal({ type: 'ocr.finished', id: doc.id, libraryId: doc.library_id ?? null, outcome: 'failed', details: { error: describeError(err), engine: this.cfg.engine } });
      }
      throw err;
    } finally {
      this.active = null;
    }
  }

  /**
   * Lay the OCR text into the PDF and keep it: as the archive PDF of the version (built-in archive)
   * or as a new version of the document in Paperless-ngx, which then shows that PDF and takes its
   * text. A failure is logged and shown on the OCR page – the OCR text itself is not lost.
   * `savedText`: the OCR text saved in Paperless-ngx, to be put into the new version as well.
   */
  private async storeSearchablePdf(
    doc: ArchiveDocument,
    file: Uint8Array,
    result: OcrResult,
    savedText: string | null,
  ): Promise<void> {
    const repo = this.ctx.repos.ocr;
    try {
      const started = Date.now();
      const pdf = await makeSearchablePdf(
        file,
        result.pages.map((p) => p.layout),
      );
      if (!pdf) {
        log.info(`Searchable PDF of document ${doc.id}: no page needs the OCR text (all pages have text of their own)`);
        return;
      }
      const name = `${(doc.original_file_name || doc.title || `document-${doc.id}`).replace(/\.[^.]+$/, '')}.pdf`;
      const kept = pdf.kept ? `, ${pdf.kept} page(s) kept their own text` : '';
      const took = `${((Date.now() - started) / 1000).toFixed(1)}s`;
      const archive = this.ctx.archive();
      if (archive instanceof LocalBackend) {
        const sha = await archive.setArchivePdf(doc.id, pdf.data, name, doc.page_count ?? null, {
          ...OCR_ORIGIN,
          ref: 'ocr:pdf',
        });
        repo.markPdf(doc.id, 'archive', sha);
        log.info(
          `Searchable PDF of document ${doc.id} stored as its archive PDF (${pdf.pages} page(s) with the OCR text${kept}, ${took})`,
        );
      } else {
        const task = await this.ctx.paperless().uploadVersion(doc.id, pdf.data, name, OCR_VERSION_LABEL);
        repo.markPdf(doc.id, 'version', task);
        log.info(
          `Searchable PDF of document ${doc.id} uploaded to Paperless-ngx as a new version (${pdf.pages} page(s) with the OCR text${kept}, ${took})`,
        );
        if (savedText) void this.textIntoVersion(doc.id, savedText);
      }
    } catch (err) {
      const message = describeError(err);
      repo.markPdf(doc.id, 'failed', message);
      log.warn(`Searchable PDF of document ${doc.id} failed – the OCR text is kept all the same: ${message}`);
    }
  }

  /**
   * Paperless-ngx takes the text of a new version from its PDF (pdftotext): the order of the lines
   * can differ from the OCR text, and a long line of a skewed scan can come out broken in two. Once
   * the version is consumed, the OCR text that was saved goes into it as well.
   */
  private async textIntoVersion(documentId: number, text: string): Promise<void> {
    const watch = new AbortController();
    this.watching.add(watch);
    const deadline = Date.now() + this.versionWait.timeoutMs;
    try {
      while (Date.now() < deadline && !watch.signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.versionWait.intervalMs);
          timer.unref();
          watch.signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
        });
        if (watch.signal.aborted) return;
        const doc = await this.ctx.backend().getDocument(documentId);
        const newest = doc.versions?.[0];
        if (!newest || newest.is_root || newest.version_label !== OCR_VERSION_LABEL) continue;
        const r = this.ctx.repos.ocr.result(documentId);
        // Reverted (or read again) meanwhile: nothing to do.
        if (!r || r.pdf !== 'version' || r.reverted_at || r.text !== text) return;
        if (doc.content === text) return;
        const updated = await this.ctx.backend().updateDocument(documentId, { content: text }, OCR_ORIGIN);
        this.ctx.repos.ocr.markWrittenBack(documentId, r.previous_text ?? '', updated.modified ?? null);
        log.info(`OCR text of document ${documentId} saved in the new Paperless-ngx version as well`);
        return;
      }
      if (!watch.signal.aborted)
        log.warn(
          `Document ${documentId}: Paperless-ngx did not consume the searchable PDF within ${Math.round(this.versionWait.timeoutMs / 60_000)} minutes`,
        );
    } catch (err) {
      log.warn(`Could not save the OCR text in the new Paperless-ngx version of document ${documentId}: ${describeError(err)}`);
    } finally {
      this.watching.delete(watch);
    }
  }

  /** Take the searchable PDF away again (revert): the archive PDF, or the version in Paperless-ngx. */
  private async removeSearchablePdf(documentId: number): Promise<void> {
    const repo = this.ctx.repos.ocr;
    const r = repo.result(documentId);
    if (!r?.pdf || r.pdf === 'failed') return;
    try {
      const archive = this.ctx.archive();
      if (r.pdf === 'archive' && archive instanceof LocalBackend && r.pdf_ref) {
        archive.removeArchivePdf(documentId, r.pdf_ref, { ...OCR_ORIGIN, ref: 'ocr:revert' });
      } else if (r.pdf === 'version' && !(archive instanceof LocalBackend)) {
        const doc = await this.ctx.backend().getDocument(documentId);
        const ours = doc.versions?.find((v) => !v.is_root && v.version_label === OCR_VERSION_LABEL);
        if (ours) await this.ctx.paperless().deleteVersion(documentId, ours.id);
        else
          log.warn(
            `Document ${documentId}: the Paperless-ngx version with the searchable PDF was not found (not consumed yet, or deleted)`,
          );
      }
      repo.markPdf(documentId, null, null);
    } catch (err) {
      log.warn(`Could not remove the searchable PDF of document ${documentId}: ${describeError(err)}`);
    }
  }

  /**
   * Read a file sent to the OCR API server (Paperless-ngx while it consumes it, other apps). Nothing
   * is stored with a document; the caller records the text, so a document with it is not read again.
   * Works whether OCR of the own documents is on or not – the models load on demand.
   */
  async readFile(bytes: Uint8Array, opts: { label: string; signal?: AbortSignal }): Promise<OcrResult> {
    if (!(await this.isAvailable()))
      throw new UserError('OCR is not available in this installation (onnxruntime-node, sharp or @hyzyla/pdfium missing)');
    const preset = OCR_QUALITY_PRESETS[this.cfg.quality];
    const active = { documentId: null, title: opts.label, page: 0, pages: 0 };
    this.active = active;
    try {
      return await this.getEngine().run(
        bytes,
        { dpi: preset.dpi, maxPages: this.cfg.maxPages },
        (page, pages) => Object.assign(active, { page, pages }),
        opts.signal,
      );
    } finally {
      if (this.active === active) this.active = null;
    }
  }

  /** Save an OCR text in Paperless that was kept back (not better by the score) or reverted before. */
  async apply(documentId: number): Promise<void> {
    const repo = this.ctx.repos.ocr;
    const r = repo.result(documentId);
    if (!r || r.status !== 'done' || !r.text) throw new UserError('There is no OCR result for this document');
    if (r.written_back && !r.reverted_at) throw new UserError('The OCR text is already saved in Paperless');
    const backend = this.ctx.backend();
    const doc = await backend.getDocument(documentId);
    const updated = await backend.updateDocument(documentId, { content: r.text }, OCR_ORIGIN);
    this.ctx.events.emit({
      type: 'document.updated',
      id: documentId,
      fields: ['content'],
      origin: OCR_ORIGIN,
      libraryId: doc.library_id ?? null,
    });
    repo.markApplied(documentId, doc.content ?? '', updated.modified ?? null);
    this.assess({ ...updated, content: r.text });
    this.onTextChanged?.(documentId);
    log.info(`OCR text of document ${documentId} saved in Paperless on request`);
  }

  /** Put the previous Paperless text back. */
  async revert(documentId: number): Promise<void> {
    const repo = this.ctx.repos.ocr;
    const r = repo.result(documentId);
    if (!r || r.status !== 'done') throw new UserError('There is no OCR result for this document');
    if (r.reverted_at) throw new UserError('The OCR text was already reverted');
    // First the PDF: in Paperless-ngx the newest version also holds the text, deleting it brings back the one before.
    await this.removeSearchablePdf(documentId);
    if (r.written_back) {
      const updated = await this.ctx
        .backend()
        .updateDocument(documentId, { content: r.previous_text ?? '' }, { ...OCR_ORIGIN, ref: 'ocr:revert' });
      this.ctx.events.emit({
        type: 'document.updated',
        id: documentId,
        fields: ['content'],
        origin: OCR_ORIGIN,
        libraryId: updated.library_id ?? null,
      });
      repo.markReverted(documentId, updated.modified ?? null);
      this.assess({ ...updated, content: r.previous_text ?? '' });
    } else repo.markReverted(documentId, r.source_modified);
    this.onTextChanged?.(documentId);
    log.info(`OCR text of document ${documentId} reverted`);
  }

  // ------------------------------------------------------------ archive assessment

  /** Assess the text quality of all documents (only new/changed ones unless `full`). */
  assessArchive(opts: { full?: boolean } = {}): Promise<void> {
    this.assessing ??= this.doAssess(opts.full ?? false)
      .catch((err: unknown) => {
        this.assessError = describeError(err);
        log.warn(`Assessing the text quality failed: ${this.assessError}`);
      })
      .finally(() => {
        this.assessing = null;
      });
    return this.assessing;
  }

  /** Re-assess when the last run is old (called when the OCR page is opened). */
  assessIfStale(): void {
    const last = this.ctx.repos.kv.get<number>('ocr_assessed_at') ?? 0;
    if (!this.assessing && this.ctx.isConfigured() && Date.now() - last > ASSESS_INTERVAL_MS) void this.assessArchive();
  }

  private async doAssess(full: boolean): Promise<void> {
    this.assessError = null;
    const client = this.ctx.backend();
    const repo = this.ctx.repos.ocr;
    const docs = await client.listDocuments({
      fields: ['id', 'title', 'modified', 'created', 'page_count', 'correspondent', 'document_type', 'tags'],
      ordering: '-added',
      pageSize: 1000,
    });
    const known = repo.assessedVersions();
    const todo = docs.filter((d) => full || !known.has(d.id) || known.get(d.id) !== (d.modified ?? null));
    // Correspondent, type and tags come with the list anyway: kept up to date for every document,
    // also those whose text is not read again (#1124).
    const todoIds = new Set(todo.map((d) => d.id));
    repo.updateMeta(docs.filter((d) => !todoIds.has(d.id) && known.has(d.id)).map((d) => ({ id: d.id, ...metaOf(d) })));
    this.assessProgress = { done: 0, total: todo.length };
    for (let i = 0; i < todo.length; i += ASSESS_BATCH) {
      const batch = todo.slice(i, i + ASSESS_BATCH);
      const contents = await client.listDocuments({
        ids: batch.map((d) => d.id),
        fields: ['id', 'content'],
        pageSize: ASSESS_BATCH,
      });
      const byId = new Map(contents.map((c) => [c.id, c.content ?? '']));
      repo.saveAssessments(
        batch.map((d) => ({
          id: d.id,
          title: d.title ?? '',
          modified: d.modified ?? null,
          created: (d.created_date ?? d.created ?? null)?.slice(0, 10) ?? null,
          pages: d.page_count ?? null,
          quality: assessText(byId.get(d.id), d.page_count, this.cfg.poorBelow),
          ...metaOf(d),
        })),
      );
      this.assessProgress.done = Math.min(todo.length, i + batch.length);
    }
    // An empty listing is more likely a permission problem than an empty archive.
    if (docs.length) repo.removeMissing(new Set(docs.map((d) => d.id)));
    this.ctx.repos.kv.set('ocr_assessed_at', Date.now());
    if (todo.length) log.info(`Text quality assessed for ${todo.length} document(s)`);
  }

  // ------------------------------------------------------------ status

  status(queue: number): OcrStatus {
    return {
      enabled: this.cfg.enabled,
      available: (this.cfg.engine === 'vision' ? this.renderAvailable : this.available) ?? true,
      mode: this.cfg.mode,
      writeBack: this.cfg.writeBack,
      searchablePdf: this.cfg.searchablePdf,
      provider: this.cfg.engine === 'vision' ? this.cfg.vision.model.trim() || null : (this.engine?.engine.provider ?? null),
      engine: this.cfg.engine,
      model: this.model(),
      analysis: {
        running: this.assessing !== null,
        done: this.assessProgress.done,
        total: this.assessProgress.total,
        lastAt: this.ctx.repos.kv.get<number>('ocr_assessed_at') ?? null,
        error: this.assessError,
      },
      queue,
      active: this.active ? { ...this.active } : null,
      api: {
        enabled: this.cfg.apiServer,
        readToday: this.ctx.repos.ocr.remoteReads(Date.now() - 86_400_000).count,
        lastAt: this.ctx.repos.ocr.remoteReads(0).lastAt,
      },
    };
  }
}
