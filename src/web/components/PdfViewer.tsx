import { useEffect, useRef, useState } from 'react';
import {
  getDocument,
  GlobalWorkerOptions,
  version,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { ExternalLink, FileText, ZoomIn, ZoomOut } from 'lucide-react';
import { EmptyState, IconButton, LinkButton, Skeleton } from './ui';
import { t } from '../lib/i18n';

GlobalWorkerOptions.workerSrc = workerUrl;

/** Character maps, standard fonts and image decoders, copied there by the build (vite.config.ts). */
const ASSETS = `/assets/pdfjs-${version}/`;

const ZOOM = [1, 1.5, 2, 3];

/** Largest canvas in pixels: phones refuse (iOS) or run out of memory with larger ones. */
const MAX_PIXELS = 12_000_000;

/** Give the memory of a page back at once instead of waiting for the garbage collection. */
function clear(host: HTMLElement): void {
  for (const canvas of host.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
  host.replaceChildren();
}

/** One page, drawn while it is in or near the visible part of `root`. */
function PdfPage({
  pdf,
  page,
  width,
  ratio,
  root,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  width: number;
  ratio: number;
  root: HTMLElement;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  // Pages may differ in size; until a page is read it has the shape of the first one.
  const [ownRatio, setOwnRatio] = useState(ratio);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setNear(Boolean(entry?.isIntersecting)), {
      root,
      rootMargin: '100% 0px',
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clear(el);
    };
  }, [root]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    if (!near) {
      clear(el);
      return;
    }
    let gone = false;
    let task: RenderTask | undefined;
    const draw = async () => {
      const source = await pdf.getPage(page);
      if (gone) return;
      const size = source.getViewport({ scale: 1 });
      setOwnRatio(size.height / size.width);
      const wanted = (width * (window.devicePixelRatio || 1)) / size.width;
      const viewport = source.getViewport({ scale: Math.min(wanted, Math.sqrt(MAX_PIXELS / (size.width * size.height))) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.className = 'block h-full w-full';
      task = source.render({ canvas, viewport });
      await task.promise;
      if (gone) return;
      // The page drawn before (another zoom) stays visible until the new one is ready.
      clear(el);
      el.append(canvas);
    };
    draw().catch((e: unknown) => {
      if (!gone) console.error(`Page ${page} of the PDF could not be drawn`, e);
    });
    return () => {
      gone = true;
      task?.cancel();
    };
  }, [pdf, page, width, near]);

  // pdf.js keeps the decoded images of a page until it is told to let go: a long scan would fill the
  // memory of a phone. Another zoom level needs them again, so only when the page is far away.
  useEffect(() => {
    if (!near) return;
    return () => {
      pdf
        .getPage(page)
        .then((source) => source.cleanup())
        .catch(() => undefined); // the document was closed, and all of its memory with it
    };
  }, [pdf, page, near]);

  return (
    <div
      ref={host}
      role="img"
      aria-label={t('Page {page}', { page })}
      className="mx-auto mb-3 bg-white shadow-card"
      style={{ width, height: Math.round(width * ownRatio) }}
    />
  );
}

/**
 * The pages of a PDF, drawn by pdf.js, for browsers without a PDF viewer of their own inside of a page
 * (see `showsPdfInFrame`). Loaded on demand: pdf.js is larger than the rest of the interface.
 */
export default function PdfViewer({ url, title }: { url: string; title: string }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [loaded, setLoaded] = useState<{ pdf: PDFDocumentProxy; ratio: number } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    const task = getDocument({
      url,
      cMapUrl: `${ASSETS}cmaps/`,
      standardFontDataUrl: `${ASSETS}standard_fonts/`,
      wasmUrl: `${ASSETS}wasm/`,
      // The Content-Security-Policy of the interface allows no WebAssembly; pdf.js has decoders in JavaScript, too.
      useWasm: false,
      // With Paperless-ngx as the archive the server reads the whole file for every range: ask for it once.
      disableRange: true,
    });
    const load = async () => {
      const pdf = await task.promise;
      const size = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (!gone) setLoaded({ pdf, ratio: size.height / size.width });
    };
    load().catch((e: unknown) => {
      if (gone) return;
      console.error('The PDF could not be displayed', e);
      setFailed(true);
    });
    return () => {
      gone = true;
      void task.destroy();
    };
  }, [url]);

  useEffect(() => {
    if (!box) return;
    const observer = new ResizeObserver(() => setBoxWidth(box.clientWidth));
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);

  if (failed) {
    return (
      <div className="flex h-full items-center justify-center bg-surface-2 p-6">
        <EmptyState icon={<FileText className="size-6" />} title={t('The PDF could not be displayed')}>
          <LinkButton href={url} icon={<ExternalLink className="size-4" />}>
            {t('Open in a new tab')}
          </LinkButton>
        </EmptyState>
      </div>
    );
  }

  const changeZoom = (next: number) => {
    setZoom(next);
    if (!box) return;
    // Stay at the same place of the document.
    const at = box.scrollTop / box.scrollHeight;
    requestAnimationFrame(() => {
      box.scrollTop = at * box.scrollHeight;
    });
  };
  const factor = ZOOM[zoom] ?? 1;
  const width = Math.max(0, Math.floor((boxWidth - 24) * factor));
  const pages = loaded?.pdf.numPages ?? 0;

  return (
    <div className="flex h-full flex-col bg-surface-2">
      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-surface px-3 py-1.5 text-xs text-muted">
        <span className="mr-auto">{loaded && (pages === 1 ? t('{n} page', { n: pages }) : t('{n} pages', { n: pages }))}</span>
        <IconButton label={t('Zoom out')} disabled={zoom === 0} onClick={() => changeZoom(zoom - 1)}>
          <ZoomOut className="size-4" />
        </IconButton>
        <span className="w-10 text-center tabular-nums">{Math.round(factor * 100)}%</span>
        <IconButton label={t('Zoom in')} disabled={zoom === ZOOM.length - 1} onClick={() => changeZoom(zoom + 1)}>
          <ZoomIn className="size-4" />
        </IconButton>
        <LinkButton size="sm" variant="ghost" href={url} aria-label={t('Open in a new tab')} title={t('Open in a new tab')}>
          <ExternalLink className="size-4" />
        </LinkButton>
      </div>
      <div ref={setBox} role="region" aria-label={title} tabIndex={0} className="min-h-0 flex-1 overflow-auto p-3">
        {loaded && box && width > 0 ? (
          Array.from({ length: pages }, (_, i) => (
            <PdfPage key={i} pdf={loaded.pdf} page={i + 1} width={width} ratio={loaded.ratio} root={box} />
          ))
        ) : (
          <Skeleton className="h-full" />
        )}
      </div>
    </div>
  );
}
