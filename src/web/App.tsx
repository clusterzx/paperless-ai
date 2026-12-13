import { Component, lazy, Suspense, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { Redirect, Route, Switch, useLocation } from 'wouter';
import { RefreshCw } from 'lucide-react';
import { Layout } from './components/Layout';
import { Button, ConfirmProvider, EmptyState, Spinner, ToastProvider } from './components/ui';
import { ContrastProvider, SessionProvider, ThemeProvider, useSession } from './lib/session';
import { t } from './lib/i18n';
import type { TabId } from './pages/Document';

const LoginPage = lazy(() => import('./pages/Login'));
const SetupPage = lazy(() => import('./pages/Setup'));
const AppSignInPage = lazy(() => import('./pages/AppSignIn'));
const DashboardPage = lazy(() => import('./pages/Dashboard'));
const AskPage = lazy(() => import('./pages/Ask'));
const ReviewPage = lazy(() => import('./pages/Review'));
const PlaygroundPage = lazy(() => import('./pages/Playground'));
const HistoryPage = lazy(() => import('./pages/History'));
const OcrPage = lazy(() => import('./pages/Ocr'));
const CalendarPage = lazy(() => import('./pages/Calendar'));
const PromptWizardPage = lazy(() => import('./pages/PromptWizard'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const DocumentsPage = lazy(() => import('./pages/Documents'));
const DocumentPage = lazy(() => import('./pages/Document'));
const InboxPage = lazy(() => import('./pages/Inbox'));
const MetadataPage = lazy(() => import('./pages/Metadata'));
const TrashPage = lazy(() => import('./pages/Trash'));
const ShareLinksPage = lazy(() => import('./pages/ShareLinks'));
const LibrariesPage = lazy(() => import('./pages/Libraries'));
const WorkflowsPage = lazy(() => import('./pages/Workflows'));
const MigrationPage = lazy(() => import('./pages/Migration'));

function FullScreenSpinner() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spinner className="size-6" />
    </div>
  );
}

/** Shows a friendly message instead of a blank page when a page crashes or cannot be loaded (e.g. after an upgrade). */
class ErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  override componentDidUpdate(prev: { resetKey: string }) {
    // Navigating to another page gives it a fresh start.
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState
          title={t('This page could not be displayed')}
          action={
            <Button variant="primary" icon={<RefreshCw className="size-4" />} onClick={() => window.location.reload()}>
              {t('Reload')}
            </Button>
          }
        >
          {t('If Paperless-AI was updated in the meantime, reloading loads the new version.')}
          <span className="mt-2 block font-mono text-xs break-words text-faint">{this.state.error.message}</span>
        </EmptyState>
      </div>
    );
  }
}

/** Where the browser confirms the sign-in of an app (#1117, see appSignIn.ts). */
const APP_SIGN_IN = '/app-sign-in';

function Routes() {
  const { session } = useSession();
  const [location, navigate] = useLocation();

  useEffect(() => {
    // The confirmation of an app's single sign-on (#1117) stands on its own.
    if (!session || location === APP_SIGN_IN) return;
    const target = session.setupRequired
      ? session.needsUser || session.authenticated
        ? '/setup'
        : '/login'
      : !session.authenticated
        ? '/login'
        : null;
    // `next` keeps the raw query string (wouter's useSearch() returns it decoded).
    if (target === '/setup' && location !== '/setup') navigate('/setup', { replace: true });
    else if (target === '/login' && location !== '/login')
      navigate(`/login?next=${encodeURIComponent(location + window.location.search)}`, { replace: true });
    else if (target === null && (location === '/setup' || location === '/login')) navigate('/', { replace: true });
  }, [session, location, navigate]);

  if (!session) return <FullScreenSpinner />;

  // In the system browser after single sign-on, whether this browser is signed in to Paperless-AI or not.
  if (location === APP_SIGN_IN) {
    return (
      <ErrorBoundary resetKey={location}>
        <Suspense fallback={<FullScreenSpinner />}>
          <AppSignInPage />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (!session.authenticated || session.setupRequired) {
    return (
      <ErrorBoundary resetKey={location}>
        <Suspense fallback={<FullScreenSpinner />}>
          <Switch>
            <Route path="/setup" component={SetupPage} />
            <Route path="/login" component={LoginPage} />
            <Route>
              <FullScreenSpinner />
            </Route>
          </Switch>
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <Layout>
      <ErrorBoundary resetKey={location}>
        <Suspense fallback={<FullScreenSpinner />}>
          <Switch>
            <Route path="/" component={DashboardPage} />
            <Route path="/documents" component={DocumentsPage} />
            <Route path="/documents/:id" component={DocumentPage} />
            {/* Document pages of Paperless-ngx (/documents/12/details, …/notes): ids stay the same when moving here */}
            <Route path="/documents/:id/:section" component={NgxDocumentRedirect} />
            <Route path="/inbox" component={InboxPage} />
            <Route path="/metadata" component={MetadataPage} />
            <Route path="/trash" component={TrashPage} />
            <Route path="/share-links" component={ShareLinksPage} />
            <Route path="/libraries" component={LibrariesPage} />
            <Route path="/workflows" component={WorkflowsPage} />
            <Route path="/workflows/:id" component={WorkflowsPage} />
            <Route path="/migration" component={MigrationPage} />
            <Route path="/ask" component={AskPage} />
            <Route path="/chat" component={ChatRedirect} />
            <Route path="/review" component={ReviewPage} />
            <Route path="/playground" component={PlaygroundPage} />
            {/* The prompt library and the logs are tabs of the settings now (#1094). */}
            <Route path="/prompts">
              <Redirect to="/settings?tab=prompt" replace />
            </Route>
            <Route path="/history" component={HistoryPage} />
            <Route path="/ocr" component={OcrPage} />
            <Route path="/calendar" component={CalendarPage} />
            <Route path="/prompt-wizard" component={PromptWizardPage} />
            <Route path="/settings" component={SettingsPage} />
            <Route path="/logs">
              <Redirect to="/settings?tab=logs" replace />
            </Route>
            {/* Old URLs of Paperless-AI ≤ 3.x */}
            <Route path="/dashboard">
              <Redirect to="/" />
            </Route>
            <Route path="/rag">
              <Redirect to="/ask" />
            </Route>
            <Route path="/manual">
              <Redirect to="/review" />
            </Route>
            <Route path="/debug">
              <Redirect to="/settings?tab=logs" />
            </Route>
            <Route path="/login">
              <Redirect to="/" />
            </Route>
            <Route>
              <div className="p-10 text-center text-muted">{t('Page not found.')}</div>
            </Route>
          </Switch>
        </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}

/** The chat is a tab of every document now; old links (/chat?doc=…) open it there. */
function ChatRedirect() {
  const doc = Number(new URLSearchParams(window.location.search).get('doc'));
  return <Redirect to={Number.isInteger(doc) && doc > 0 ? `/documents/${doc}?tab=chat` : '/documents'} replace />;
}

/** The tabs of a document page in Paperless-ngx that have one here; the others open the details. */
const NGX_TABS = new Map<string, TabId>([
  ['content', 'text'],
  ['notes', 'notes'],
  ['history', 'activity'],
]);

function NgxDocumentRedirect({ params }: { params: { id: string; section: string } }) {
  const tab = NGX_TABS.get(params.section);
  return <Redirect to={`/documents/${params.id}${tab ? `?tab=${tab}` : ''}`} replace />;
}

export default function App() {
  return (
    <ThemeProvider>
      <SessionProvider>
        <ContrastProvider>
          <ToastProvider>
            <ConfirmProvider>
              <Routes />
            </ConfirmProvider>
          </ToastProvider>
        </ContrastProvider>
      </SessionProvider>
    </ThemeProvider>
  );
}
