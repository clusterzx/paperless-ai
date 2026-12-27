import { cn } from '../lib/format';
import { t } from '../lib/i18n';

/** The Paperless-AI logo (public/logo.svg), in the lighter violet of the dark theme where it is dark. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="237 236 781 781" aria-hidden className={cn('size-8 shrink-0 fill-[#6035ed] dark:fill-[#8f7dff]', className)}>
      <path
        fillRule="evenodd"
        d="M341 246 H709 C870 246 998 375 998 551 C998 732 857 866 675 866 H485 C474 866 466 874 466 885 V972 C466 992 451 1007 432 1007 H294 C273 1007 257 991 257 970 V330 C257 284 294 246 341 246 Z M455 339 C417 339 386 370 386 410 V805 C414 794 439 789 465 789 H716 C785 789 841 736 841 666 V524 H681 C653 524 632 504 632 476 V339 Z M681 346 L810 475 H696 C687 475 681 470 681 460 Z"
      />
      <path d="M600 506 C591 506 587 512 585 523 C572 583 548 609 483 625 C462 630 462 646 483 651 C548 666 572 691 585 752 C589 772 611 772 615 752 C628 691 652 666 719 651 C741 646 741 630 719 625 C652 610 628 583 615 523 C613 512 609 506 600 506 Z" />
    </svg>
  );
}

export function Wordmark({ className, version }: { className?: string; version?: string }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
      <Logo />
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
