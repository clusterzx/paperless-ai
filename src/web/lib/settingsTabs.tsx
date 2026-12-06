/**
 * The tabs of the administrators' settings (#1094): five groups, the ids that links use, and the
 * tabs that were merged into others. Shared by the settings page and ⌘K (kept out of the page so
 * that the navigation does not load it).
 */
import type { ReactNode } from 'react';
import {
  Activity,
  Archive as ArchiveIcon,
  Bot,
  DatabaseBackup,
  KeyRound,
  ListChecks,
  LogIn,
  Mail,
  MessageSquareQuote,
  ScanText,
  ScrollText,
  Sparkles,
  Stethoscope,
  UserCog,
  Users,
  Webhook,
} from 'lucide-react';
import { t } from './i18n';

export const TAB_IDS = [
  'archive',
  'backup',
  'ai',
  'processing',
  'prompt',
  'ocr',
  'rag',
  'users',
  'signin',
  'integrations',
  'notifications',
  'logs',
  'diagnostics',
  'audit',
  'account',
  'keys',
] as const;
/** Tabs that were merged into others (#1094): old links still open the right one. */
export const MERGED_TABS: Record<string, (typeof TAB_IDS)[number]> = { connection: 'archive', fields: 'processing', external: 'prompt' };
export type TabId = (typeof TAB_IDS)[number];

/** The tabs of the administrators' settings, in five groups (#1094). Also the targets of ⌘K. */
export function settingsTabs(): { id: TabId; label: string; icon: ReactNode; group: string }[] {
  const archiveGroup = t('Archive & data');
  const aiGroup = t('AI & processing');
  const accessGroup = t('Access & integrations');
  const systemGroup = t('System & diagnostics');
  const personalGroup = t('Personal');
  return [
    { id: 'archive', label: t('Archive & connection'), icon: <ArchiveIcon className="size-4" />, group: archiveGroup },
    { id: 'backup', label: t('Backup'), icon: <DatabaseBackup className="size-4" />, group: archiveGroup },
    { id: 'ai', label: t('AI provider'), icon: <Bot className="size-4" />, group: aiGroup },
    { id: 'processing', label: t('Processing & fields'), icon: <ListChecks className="size-4" />, group: aiGroup },
    { id: 'prompt', label: t('Prompts & rules'), icon: <MessageSquareQuote className="size-4" />, group: aiGroup },
    { id: 'ocr', label: 'OCR', icon: <ScanText className="size-4" />, group: aiGroup },
    { id: 'rag', label: t('Ask your archive'), icon: <Sparkles className="size-4" />, group: aiGroup },
    { id: 'users', label: t('Users & groups'), icon: <Users className="size-4" />, group: accessGroup },
    { id: 'signin', label: t('Sign-in'), icon: <LogIn className="size-4" />, group: accessGroup },
    { id: 'integrations', label: t('API & webhooks'), icon: <Webhook className="size-4" />, group: accessGroup },
    { id: 'notifications', label: t('Notifications'), icon: <Mail className="size-4" />, group: accessGroup },
    { id: 'logs', label: t('Live log'), icon: <Activity className="size-4" />, group: systemGroup },
    { id: 'diagnostics', label: t('Diagnostics'), icon: <Stethoscope className="size-4" />, group: systemGroup },
    { id: 'audit', label: t('Audit log'), icon: <ScrollText className="size-4" />, group: systemGroup },
    { id: 'account', label: t('Account'), icon: <UserCog className="size-4" />, group: personalGroup },
    { id: 'keys', label: t('API keys'), icon: <KeyRound className="size-4" />, group: personalGroup },
  ];
}

