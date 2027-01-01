import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { backgroundActivity, currentAction, onActions, startActivity, type Activity } from '../lib/activity';
import { t } from '../lib/i18n';
import { checkProcessingSoon, onProcessingError, useProcessingStatus } from '../lib/processing';
import { useUploads } from '../lib/uploads';
import { LogoFace } from './Brand';

/** Something short still shows its face for this long. */
const AT_LEAST_MS = 700;

/** What to show: an action of this tab first, then the uploads and the server. */
function useActivity(): Activity | null {
  const action = useSyncExternalStore(onActions, currentAction, currentAction);
  const status = useProcessingStatus();
  const uploads = useUploads();
  const background = useMemo(() => backgroundActivity(status, uploads, t), [status, uploads]);
  // A stored upload is analysed next.
  const stored = uploads.filter((u) => u.state === 'done').length;
  useEffect(() => {
    if (stored) checkProcessingSoon();
  }, [stored]);
  return action ?? background;
}

/** Errors of the processing on the server, shown by every StatusLogo (used once, in the layout). */
export function useProcessingErrorFace(): void {
  useEffect(() => onProcessingError((message) => startActivity('error', message).fail(message)), []);
}

/**
 * The logo of the app: its face shows what is going on (searching, thinking, answering, an error,
 * a break), with the text as tooltip. Otherwise it just looks at you.
 */
export function StatusLogo({ className }: { className?: string }) {
  const activity = useActivity();
  const [shown, setShown] = useState<Activity | null>(activity);
  const since = useRef(0);
  useEffect(() => {
    if (activity) {
      if (!since.current) since.current = Date.now();
      setShown(activity);
      return;
    }
    const timer = setTimeout(
      () => {
        since.current = 0;
        setShown(null);
      },
      Math.max(0, since.current + AT_LEAST_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [activity]);

  return (
    <span className="shrink-0" {...(shown && { role: 'img', title: shown.label, 'aria-label': shown.label })}>
      <LogoFace face={shown?.face ?? 'ready'} className={className} />
    </span>
  );
}
