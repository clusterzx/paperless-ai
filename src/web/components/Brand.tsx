import type { ReactNode } from 'react';
import type { Face } from '../lib/activity';
import { cn } from '../lib/format';
import { t } from '../lib/i18n';

const BODY =
  'M0 54 A54 54 0 0 1 54 0 H138 A5 5 0 0 1 143 5 V53 A14 14 0 0 0 157 67 H205 A5 5 0 0 1 210 72 V118 A54 54 0 0 1 156 172 H53.8 A5 5 0 0 0 50.6 173.2 L9.9 207.6 A6 6 0 0 1 0 203.1 Z';
const FOLD = 'M154 12.1 A5 5 0 0 1 162.5 8.5 L201.5 47.5 A5 5 0 0 1 197.9 56 H162 A8 8 0 0 1 154 48 Z';
const EYES =
  'M55.5 94.5 A12.5 12.5 0 0 1 80.5 94.5 V113.5 A12.5 12.5 0 0 1 55.5 113.5 Z M113.5 94.5 A12.5 12.5 0 0 1 138.5 94.5 V113.5 A12.5 12.5 0 0 1 113.5 113.5 Z';
const VIEW_BOX = '-3 -3 216 216';

/** The Paperless-AI logo (public/logo.svg) in the accent colour of the theme. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox={VIEW_BOX} aria-hidden className={cn('size-8 shrink-0 fill-accent', className)}>
      <path fillRule="evenodd" d={`${BODY} ${EYES}`} />
      <path d={FOLD} />
    </svg>
  );
}

/** The eyes of each state, moved by the `.face-*` animations (styles.css). */
const FACES: Record<Face | 'ready', ReactNode> = {
  ready: <path className="fill-current stroke-none" d={EYES} />,
  // One eye is a magnifying glass.
  search: (
    <>
      <path className="fill-current stroke-none" d="M49.5 96 A10.5 10.5 0 0 1 70.5 96 V112 A10.5 10.5 0 0 1 49.5 112 Z" />
      <circle cx="112" cy="100" r="17.5" strokeWidth="12" />
      <path d="M126.5 114.5 L141 129" />
    </>
  ),
  think: [63.5, 97, 130.5].map((x) => <circle key={x} className="fill-current stroke-none" cx={x} cy="104" r="12" />),
  answer: <path d="M52 112 A16 16 0 0 1 84 112 M110 112 A16 16 0 0 1 142 112" />,
  error: <path d="M56 92 L80 116 M80 92 L56 116 M114 92 L138 116 M138 92 L114 116" />,
  pause: <path d="M54.5 104 H81.5 M112.5 104 H139.5" />,
};

/** The logo with the face of what Paperless-AI is doing, animated (StatusLogo). */
export function LogoFace({ face, className }: { face: Face | 'ready'; className?: string }) {
  return (
    <svg viewBox={VIEW_BOX} aria-hidden className={cn('block size-8 fill-accent', className)}>
      <path d={BODY} />
      <path d={FOLD} />
      {/* The key starts the animation anew with every face. */}
      <g key={face} className="animate-face text-on-accent">
        <g className={`face-${face} fill-none stroke-current`} strokeWidth="15" strokeLinecap="round">
          {FACES[face]}
        </g>
      </g>
    </svg>
  );
}

export function Wordmark({ className, version, logo = <Logo /> }: { className?: string; version?: string; logo?: ReactNode }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
      {logo}
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-fg">Paperless-AI</span>
        {version && (
          <span className="rounded-full border border-border px-1.5 py-px font-mono text-[10px] text-faint">v{version}</span>
        )}
      </div>
    </div>
  );
}

/** This is no project of Paperless-ngx: on the sign-in and setup pages and in the account menu. */
export function IndependentNote({ className }: { className?: string }) {
  return (
    <p className={cn('text-xs text-muted', className)}>
      {t('Paperless-AI is an independent project, not affiliated with Paperless-ngx.')}
    </p>
  );
}
