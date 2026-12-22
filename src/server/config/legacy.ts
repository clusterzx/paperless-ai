/**
 * Mapping between the environment variables used by Paperless-AI ≤ 3.x
 * (stored in data/.env) and the new structured configuration.
 *
 * The same mapping serves two purposes:
 *  1. one-time migration of an existing data/.env into data/config.json
 *  2. environment variable overrides (e.g. set in docker-compose), which
 *     always win over values stored in config.json.
 */
import { isAppRedirectUri } from '../util/appRedirectUri.js';
import type { AppConfig, CustomFieldConfig, DeepPartial } from './schema.js';
import { CUSTOM_FIELD_TYPES } from './schema.js';
import { normalizePaperlessUrl } from './url.js';
import { CHAT_INSTRUCTIONS_MAX, SEARCH_INSTRUCTIONS_MAX } from '../../shared/chatPrompt.js';

type Env = Record<string, string | undefined>;

export function parseBool(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (['yes', 'true', '1', 'on', 'y'].includes(v)) return true;
  if (['no', 'false', '0', 'off', 'n', ''].includes(v)) return false;
  return undefined;
}

function parseList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseIntSafe(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

export { normalizePaperlessUrl };

/** Legacy SYSTEM_PROMPT values were stored with literal "\n" sequences and backticks. */
export function decodeLegacyPrompt(value: string): string {
  let v = value;
  if (v.startsWith('`')) v = v.slice(1);
  if (v.endsWith('`')) v = v.slice(0, -1);
  return v
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();
}

/** A JSON array (e.g. PROMPT_RULES); anything else is ignored. The schema validates the entries. */
export function parseJsonArray(value: string | undefined): unknown[] | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function parseLegacyCustomFields(value: string | undefined): CustomFieldConfig[] | undefined {
  if (!value?.trim()) return undefined;
  try {
    const parsed = JSON.parse(value) as { custom_fields?: { value?: string; data_type?: string; currency?: string }[] };
    const list = Array.isArray(parsed) ? parsed : parsed.custom_fields;
    if (!Array.isArray(list)) return undefined;
    return list
      .filter((f) => typeof f?.value === 'string' && f.value.trim())
      .map((f) => ({
        name: f.value!.trim(),
        type: (CUSTOM_FIELD_TYPES as readonly string[]).includes(f.data_type ?? '')
          ? (f.data_type as CustomFieldConfig['type'])
          : 'string',
        currency: f.currency && /^[A-Za-z]{3}$/.test(f.currency) ? f.currency.toUpperCase() : undefined,
        description: '',
      }));
  } catch {
    return undefined;
  }
}

function set(target: Record<string, unknown>, path: string, value: unknown): void {
  if (value === undefined) return;
  const keys = path.split('.');
  let obj = target;
  for (const k of keys.slice(0, -1)) {
    if (typeof obj[k] !== 'object' || obj[k] === null) obj[k] = {};
    obj = obj[k] as Record<string, unknown>;
  }
  obj[keys[keys.length - 1]] = value;
}

interface Mapping {
  env: string;
  path: string;
  parse: (v: string) => unknown;
}

const s = (v: string) => v.trim();
/** OLLAMA_THINK: auto/off/on/low/medium/high, or a boolean. */
function parseThink(v: string): string | undefined {
  const value = v.trim().toLowerCase();
  if (['auto', 'off', 'on', 'low', 'medium', 'high'].includes(value)) return value;
  const flag = parseBool(value);
  return flag === undefined ? undefined : flag ? 'on' : 'off';
}
const b = (v: string) => parseBool(v);
const i = (v: string) => parseIntSafe(v);

export const ENV_MAPPINGS: Mapping[] = [
  // Both name the internal URL; PAPERLESS_API_URL (the 3.x name) wins when both are set.
  { env: 'PAPERLESS_URL', path: 'paperless.url', parse: (v) => normalizePaperlessUrl(v) },
  { env: 'PAPERLESS_API_URL', path: 'paperless.url', parse: (v) => normalizePaperlessUrl(v) },
  { env: 'PAPERLESS_API_TOKEN', path: 'paperless.token', parse: s },
  { env: 'PAPERLESS_USERNAME', path: 'paperless.username', parse: s },
  { env: 'PAPERLESS_PUBLIC_URL', path: 'paperless.publicUrl', parse: (v) => normalizePaperlessUrl(v) },

  {
    env: 'PAPERLESS_AI_ARCHIVE',
    path: 'archive.mode',
    parse: (v) => (/^(builtin|built-in|standalone)$/i.test(v.trim()) ? 'builtin' : v.trim().toLowerCase()),
  },
  { env: 'PAPERLESS_AI_STORAGE_DIR', path: 'archive.builtin.storageDir', parse: s },
  { env: 'PAPERLESS_AI_WORKFLOW_HTTP_ACCESS', path: 'workflows.httpAccess', parse: (v) => v.trim().toLowerCase() },
  { env: 'PAPERLESS_AI_WORKFLOW_HTTP_ALLOWED_HOSTS', path: 'workflows.httpAllowedHosts', parse: (v) => parseList(v) },
  { env: 'PAPERLESS_AI_SMTP_HOST', path: 'notifications.smtp.host', parse: s },
  { env: 'PAPERLESS_AI_SMTP_PORT', path: 'notifications.smtp.port', parse: s },
  { env: 'PAPERLESS_AI_SMTP_SECURITY', path: 'notifications.smtp.security', parse: s },
  { env: 'PAPERLESS_AI_SMTP_USER', path: 'notifications.smtp.username', parse: s },
  { env: 'PAPERLESS_AI_SMTP_PASSWORD', path: 'notifications.smtp.password', parse: s },
  { env: 'PAPERLESS_AI_SMTP_FROM', path: 'notifications.smtp.from', parse: s },
  { env: 'PAPERLESS_AI_CONSUME_DIR', path: 'archive.builtin.consumeDir', parse: s },
  { env: 'PAPERLESS_AI_MAIL_OAUTH_MICROSOFT_CLIENT_ID', path: 'archive.builtin.mailOAuth.microsoft.clientId', parse: s },
  { env: 'PAPERLESS_AI_MAIL_OAUTH_MICROSOFT_CLIENT_SECRET', path: 'archive.builtin.mailOAuth.microsoft.clientSecret', parse: s },
  { env: 'PAPERLESS_AI_MAIL_OAUTH_MICROSOFT_TENANT', path: 'archive.builtin.mailOAuth.microsoft.tenant', parse: s },
  { env: 'PAPERLESS_AI_MAIL_OAUTH_GOOGLE_CLIENT_ID', path: 'archive.builtin.mailOAuth.google.clientId', parse: s },
  { env: 'PAPERLESS_AI_MAIL_OAUTH_GOOGLE_CLIENT_SECRET', path: 'archive.builtin.mailOAuth.google.clientSecret', parse: s },
  { env: 'PAPERLESS_AI_FOLDER_VIEW', path: 'archive.builtin.folderView.enabled', parse: b },
  { env: 'PAPERLESS_AI_SHARE_LINKS', path: 'archive.builtin.shareLinks', parse: b },
  // Barcodes: the names of Paperless-ngx (consumer settings), then our own.
  { env: 'PAPERLESS_CONSUMER_ENABLE_BARCODES', path: 'archive.builtin.barcodes.split', parse: b },
  { env: 'PAPERLESS_CONSUMER_BARCODE_STRING', path: 'archive.builtin.barcodes.separator', parse: s },
  { env: 'PAPERLESS_CONSUMER_BARCODE_RETAIN_SPLIT_PAGES', path: 'archive.builtin.barcodes.keepSeparatorPages', parse: b },
  { env: 'PAPERLESS_CONSUMER_ENABLE_ASN_BARCODE', path: 'archive.builtin.barcodes.asn', parse: b },
  { env: 'PAPERLESS_CONSUMER_ASN_BARCODE_PREFIX', path: 'archive.builtin.barcodes.asnPrefix', parse: s },
  { env: 'PAPERLESS_CONSUMER_ENABLE_TAG_BARCODE', path: 'archive.builtin.barcodes.tags', parse: b },
  { env: 'PAPERLESS_CONSUMER_BARCODE_MAX_PAGES', path: 'archive.builtin.barcodes.maxPages', parse: i },
  { env: 'PAPERLESS_AI_BARCODE_SPLIT', path: 'archive.builtin.barcodes.split', parse: b },
  { env: 'PAPERLESS_AI_BARCODE_SEPARATOR', path: 'archive.builtin.barcodes.separator', parse: s },
  { env: 'PAPERLESS_AI_BARCODE_ASN', path: 'archive.builtin.barcodes.asn', parse: b },
  { env: 'PAPERLESS_AI_BARCODE_TAGS', path: 'archive.builtin.barcodes.tags', parse: b },
  { env: 'PAPERLESS_AI_FOLDER_VIEW_DIR', path: 'archive.builtin.folderView.dir', parse: s },
  { env: 'PAPERLESS_AI_FOLDER_VIEW_TEMPLATE', path: 'archive.builtin.folderView.template', parse: s },
  // As in Paperless-ngx.
  { env: 'PAPERLESS_FILENAME_FORMAT', path: 'archive.builtin.folderView.template', parse: s },
  { env: 'PAPERLESS_AI_EXPORT_DIR', path: 'archive.builtin.exportDir', parse: s },
  { env: 'PAPERLESS_AI_CONSUME_POLL', path: 'archive.builtin.consumePollSeconds', parse: i },
  { env: 'PAPERLESS_AI_MAIL_POLL', path: 'archive.builtin.mailPollMinutes', parse: i },
  { env: 'PAPERLESS_AI_MAX_UPLOAD_MB', path: 'archive.builtin.maxUploadMb', parse: i },
  { env: 'PAPERLESS_AI_OFFICE', path: 'archive.builtin.office.enabled', parse: b },
  { env: 'PAPERLESS_AI_OFFICE_IDLE_MINUTES', path: 'archive.builtin.office.idleMinutes', parse: i },
  { env: 'PAPERLESS_AI_OFFICE_TIMEOUT', path: 'archive.builtin.office.timeoutSeconds', parse: i },

  { env: 'AI_PROVIDER', path: 'ai.provider', parse: (v) => v.trim().toLowerCase() },
  { env: 'OPENAI_API_KEY', path: 'ai.openai.apiKey', parse: s },
  { env: 'OPENAI_MODEL', path: 'ai.openai.model', parse: s },
  { env: 'ANTHROPIC_API_KEY', path: 'ai.anthropic.apiKey', parse: s },
  { env: 'ANTHROPIC_MODEL', path: 'ai.anthropic.model', parse: s },
  { env: 'ANTHROPIC_BASE_URL', path: 'ai.anthropic.baseUrl', parse: s },
  { env: 'OLLAMA_API_URL', path: 'ai.ollama.url', parse: s },
  { env: 'OLLAMA_MODEL', path: 'ai.ollama.model', parse: s },
  { env: 'OLLAMA_KEEP_ALIVE', path: 'ai.ollama.keepAlive', parse: s },
  { env: 'OLLAMA_CONTEXT_SIZE', path: 'ai.ollama.contextSize', parse: i },
  { env: 'OLLAMA_NUM_CTX', path: 'ai.ollama.contextSize', parse: i },
  { env: 'OLLAMA_THINK', path: 'ai.ollama.think', parse: (v) => parseThink(v) },
  { env: 'OLLAMA_UNLOAD_WHEN_IDLE', path: 'ai.ollama.unloadWhenIdle', parse: b },
  { env: 'CUSTOM_BASE_URL', path: 'ai.custom.baseUrl', parse: s },
  { env: 'CUSTOM_API_KEY', path: 'ai.custom.apiKey', parse: s },
  { env: 'CUSTOM_MODEL', path: 'ai.custom.model', parse: s },
  { env: 'CUSTOM_EXTRA_BODY', path: 'ai.custom.extraBody', parse: s },
  { env: 'AZURE_ENDPOINT', path: 'ai.azure.endpoint', parse: s },
  { env: 'AZURE_API_KEY', path: 'ai.azure.apiKey', parse: s },
  { env: 'AZURE_DEPLOYMENT_NAME', path: 'ai.azure.deployment', parse: s },
  { env: 'AZURE_API_VERSION', path: 'ai.azure.apiVersion', parse: s },
  { env: 'TOKEN_LIMIT', path: 'ai.tokenLimit', parse: i },
  { env: 'RESPONSE_TOKENS', path: 'ai.responseTokens', parse: i },
  { env: 'AI_TEMPERATURE', path: 'ai.temperature', parse: (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined) },
  { env: 'AI_TIMEOUT_SECONDS', path: 'ai.timeoutSeconds', parse: i },

  { env: 'SCAN_INTERVAL', path: 'processing.scanInterval', parse: s },
  {
    env: 'DISABLE_AUTOMATIC_PROCESSING',
    path: 'processing.automatic',
    parse: (v) => (parseBool(v) === undefined ? undefined : !parseBool(v)),
  },
  { env: 'PROCESS_PREDEFINED_DOCUMENTS', path: 'processing.onlyTagged', parse: b },
  { env: 'TAGS', path: 'processing.tags', parse: (v) => parseList(v) },
  { env: 'EXCLUDE_TAGS', path: 'processing.excludeTags', parse: (v) => parseList(v) },
  { env: 'REMOVE_TRIGGER_TAGS', path: 'processing.removeTriggerTags', parse: b },
  { env: 'ADD_AI_PROCESSED_TAG', path: 'processing.addProcessedTag', parse: b },
  { env: 'AI_PROCESSED_TAG_NAME', path: 'processing.processedTagName', parse: s },
  { env: 'USE_PROMPT_TAGS', path: 'processing.usePromptTags', parse: b },
  { env: 'PROMPT_TAGS', path: 'processing.promptTags', parse: (v) => parseList(v) },
  { env: 'USE_EXISTING_DATA', path: 'processing.useExistingData', parse: b },
  { env: 'OVERWRITE_CORRESPONDENT', path: 'processing.overwriteCorrespondent', parse: b },
  { env: 'SHARE_CREATED_OBJECTS', path: 'processing.shareCreatedObjects', parse: b },
  { env: 'SYSTEM_PROMPT', path: 'processing.systemPrompt', parse: (v) => decodeLegacyPrompt(v) || undefined },
  { env: 'ACTIVATE_TAGGING', path: 'processing.functions.tags', parse: b },
  { env: 'ACTIVATE_CORRESPONDENTS', path: 'processing.functions.correspondent', parse: b },
  { env: 'ACTIVATE_DOCUMENT_TYPE', path: 'processing.functions.documentType', parse: b },
  { env: 'ACTIVATE_TITLE', path: 'processing.functions.title', parse: b },
  { env: 'ACTIVATE_CUSTOM_FIELDS', path: 'processing.functions.customFields', parse: b },
  { env: 'ACTIVATE_DOCUMENT_DATE', path: 'processing.functions.documentDate', parse: b },
  { env: 'ACTIVATE_CALENDAR', path: 'processing.functions.events', parse: b },
  { env: 'RESTRICT_TO_EXISTING_TAGS', path: 'processing.restrict.tags', parse: b },
  { env: 'RESTRICT_TO_EXISTING_CORRESPONDENTS', path: 'processing.restrict.correspondents', parse: b },
  { env: 'RESTRICT_TO_EXISTING_DOCUMENT_TYPES', path: 'processing.restrict.documentTypes', parse: b },
  { env: 'CUSTOM_FIELDS', path: 'processing.customFields', parse: (v) => parseLegacyCustomFields(v) },
  { env: 'PROMPT_RULES', path: 'processing.promptRules', parse: (v) => parseJsonArray(v) },
  { env: 'PROCESSING_CONCURRENCY', path: 'processing.concurrency', parse: i },

  { env: 'EXTERNAL_API_ENABLED', path: 'externalApi.enabled', parse: b },
  { env: 'EXTERNAL_API_URL', path: 'externalApi.url', parse: s },
  { env: 'EXTERNAL_API_METHOD', path: 'externalApi.method', parse: (v) => v.trim().toUpperCase() },
  { env: 'EXTERNAL_API_HEADERS', path: 'externalApi.headers', parse: (v) => v || undefined },
  { env: 'EXTERNAL_API_BODY', path: 'externalApi.body', parse: (v) => v || undefined },
  { env: 'EXTERNAL_API_TIMEOUT', path: 'externalApi.timeoutMs', parse: i },
  { env: 'EXTERNAL_API_TRANSFORM', path: 'externalApi.transform', parse: (v) => v },

  { env: 'RAG_SERVICE_ENABLED', path: 'rag.enabled', parse: b },
  { env: 'RAG_ENABLED', path: 'rag.enabled', parse: b },
  { env: 'RAG_EMBEDDING_PROVIDER', path: 'rag.embeddingProvider', parse: (v) => v.trim().toLowerCase() },
  { env: 'RAG_EMBEDDING_MODEL', path: 'rag.embeddingModel', parse: s },
  { env: 'BACKUP_ENABLED', path: 'backup.enabled', parse: b },
  { env: 'BACKUP_DIR', path: 'backup.dir', parse: s },
  { env: 'BACKUP_SCHEDULE', path: 'backup.schedule', parse: (v) => v.trim().toLowerCase() },
  { env: 'BACKUP_TIME', path: 'backup.time', parse: s },
  { env: 'BACKUP_WEEKDAY', path: 'backup.weekday', parse: i },
  { env: 'BACKUP_KEEP', path: 'backup.keep', parse: i },
  { env: 'BACKUP_KEEP_DAILY', path: 'backup.keep', parse: i },
  { env: 'BACKUP_KEEP_WEEKLY', path: 'backup.keepWeekly', parse: i },
  { env: 'BACKUP_KEEP_MONTHLY', path: 'backup.keepMonthly', parse: i },
  { env: 'BACKUP_KEEP_YEARLY', path: 'backup.keepYearly', parse: i },
  { env: 'BACKUP_PASSWORD', path: 'backup.password', parse: s },
  { env: 'BACKUP_INCLUDE_INDEX', path: 'backup.includeIndex', parse: b },
  { env: 'BACKUP_WEBHOOK_URL', path: 'backup.webhookUrl', parse: s },
  { env: 'RAG_EMBEDDING_BASE_URL', path: 'rag.embeddingUrl', parse: s },
  { env: 'RAG_EMBEDDING_API_KEY', path: 'rag.embeddingApiKey', parse: s },
  { env: 'RAG_QUERY_PROMPT', path: 'rag.queryPrompt', parse: (v) => v },
  { env: 'RAG_DOCUMENT_PROMPT', path: 'rag.documentPrompt', parse: (v) => v },
  { env: 'RAG_QUERY_EXPANSION', path: 'rag.queryExpansion', parse: b },
  // Separate AI provider/model for the chat and its query analysis (#1141).
  { env: 'RAG_CHAT_LLM_ENABLED', path: 'rag.chatLlmEnabled', parse: b },
  { env: 'RAG_CHAT_INSTRUCTIONS', path: 'rag.chatInstructions', parse: (v) => decodeLegacyPrompt(v).slice(0, CHAT_INSTRUCTIONS_MAX) || undefined },
  { env: 'RAG_SEARCH_INSTRUCTIONS', path: 'rag.searchInstructions', parse: (v) => decodeLegacyPrompt(v).slice(0, SEARCH_INSTRUCTIONS_MAX) || undefined },
  { env: 'RAG_CHAT_AI_PROVIDER', path: 'rag.chat.provider', parse: (v) => v.trim().toLowerCase() },
  { env: 'RAG_CHAT_TOKEN_LIMIT', path: 'rag.chat.tokenLimit', parse: i },
  { env: 'RAG_CHAT_RESPONSE_TOKENS', path: 'rag.chat.responseTokens', parse: i },
  { env: 'RAG_CHAT_TEMPERATURE', path: 'rag.chat.temperature', parse: (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined) },
  { env: 'RAG_CHAT_TIMEOUT_SECONDS', path: 'rag.chat.timeoutSeconds', parse: i },
  { env: 'RAG_CHAT_OLLAMA_CONTEXT_SIZE', path: 'rag.chat.ollama.contextSize', parse: i },
  { env: 'RAG_CHAT_OLLAMA_THINK', path: 'rag.chat.ollama.think', parse: parseThink },
  { env: 'RAG_CHAT_OLLAMA_KEEP_ALIVE', path: 'rag.chat.ollama.keepAlive', parse: s },
  { env: 'RAG_CHAT_CUSTOM_EXTRA_BODY', path: 'rag.chat.custom.extraBody', parse: s },
  { env: 'RAG_CHAT_AZURE_API_VERSION', path: 'rag.chat.azure.apiVersion', parse: s },

  { env: 'OCR_ENABLED', path: 'ocr.enabled', parse: b },
  { env: 'OCR_MODE', path: 'ocr.mode', parse: (v) => v.trim().toLowerCase() },
  { env: 'OCR_WRITE_BACK', path: 'ocr.writeBack', parse: b },
  { env: 'OCR_SEARCHABLE_PDF', path: 'ocr.searchablePdf', parse: b },
  { env: 'OCR_API_SERVER', path: 'ocr.apiServer', parse: b },
  { env: 'OCR_ENGINE', path: 'ocr.engine', parse: (v) => v.trim().toLowerCase() },
  { env: 'OCR_VISION_PROVIDER', path: 'ocr.vision.provider', parse: (v) => v.trim().toLowerCase() },
  { env: 'OCR_VISION_URL', path: 'ocr.vision.url', parse: s },
  { env: 'OCR_VISION_MODEL', path: 'ocr.vision.model', parse: s },
  { env: 'OCR_VISION_API_KEY', path: 'ocr.vision.apiKey', parse: s },
  { env: 'OCR_VISION_PROMPT', path: 'ocr.vision.prompt', parse: s },
  { env: 'OCR_VISION_TIMEOUT', path: 'ocr.vision.timeoutSeconds', parse: i },
  { env: 'OCR_VISION_PAGE_DELAY', path: 'ocr.vision.pageDelaySeconds', parse: (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined) },
  { env: 'OCR_VISION_MAX_SIDE', path: 'ocr.vision.maxSide', parse: i },
  { env: 'OCR_VISION_MAX_OUTPUT_TOKENS', path: 'ocr.vision.maxOutputTokens', parse: i },
  { env: 'OCR_VISION_TEMPERATURE', path: 'ocr.vision.temperature', parse: (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined) },
  { env: 'OCR_LANGUAGE', path: 'ocr.language', parse: (v) => v.trim().toLowerCase() },
  { env: 'OCR_QUALITY', path: 'ocr.quality', parse: (v) => v.trim().toLowerCase() },
  // "v6", "6", "PP-OCRv6" …
  {
    env: 'OCR_MODEL_VERSION',
    path: 'ocr.modelVersion',
    parse: (v) =>
      `v${v
        .trim()
        .toLowerCase()
        .replace(/^pp-?ocr/, '')
        .replace(/^v/, '')}`,
  },
  { env: 'OCR_MODEL_SIZE', path: 'ocr.modelSize', parse: (v) => v.trim().toLowerCase() },
  { env: 'OCR_DEVICE', path: 'ocr.device', parse: (v) => v.trim().toLowerCase() },
  { env: 'OCR_RELEASE', path: 'ocr.release', parse: (v) => v.trim().toLowerCase() },
  { env: 'OCR_THREADS', path: 'ocr.threads', parse: i },
  { env: 'OCR_MAX_PAGES', path: 'ocr.maxPages', parse: i },

  { env: 'PAPERLESS_AI_URL', path: 'auth.publicUrl', parse: s },
  { env: 'PASSWORD_LOGIN', path: 'auth.passwordLogin', parse: b },
  { env: 'OIDC_ENABLED', path: 'auth.oidc.enabled', parse: b },
  { env: 'OIDC_ISSUER', path: 'auth.oidc.issuer', parse: s },
  { env: 'OIDC_CLIENT_ID', path: 'auth.oidc.clientId', parse: s },
  { env: 'OIDC_CLIENT_SECRET', path: 'auth.oidc.clientSecret', parse: s },
  { env: 'OIDC_SCOPES', path: 'auth.oidc.scopes', parse: s },
  { env: 'OIDC_BUTTON_LABEL', path: 'auth.oidc.buttonLabel', parse: s },
  { env: 'OIDC_USERNAME_CLAIM', path: 'auth.oidc.usernameClaim', parse: s },
  { env: 'OIDC_GROUPS_CLAIM', path: 'auth.oidc.groupsClaim', parse: s },
  { env: 'OIDC_ALLOWED_GROUPS', path: 'auth.oidc.allowedGroups', parse: (v) => parseList(v) },
  { env: 'OIDC_ADMIN_GROUPS', path: 'auth.oidc.adminGroups', parse: (v) => parseList(v) },
  { env: 'OIDC_SYNC_GROUPS', path: 'auth.oidc.syncGroups', parse: b },
  { env: 'OIDC_AUTO_CREATE', path: 'auth.oidc.autoCreate', parse: b },
  { env: 'OIDC_PROVIDER_LOGOUT', path: 'auth.oidc.providerLogout', parse: b },
  { env: 'OIDC_APP_REDIRECT_URIS', path: 'auth.oidc.appRedirectUris', parse: (v) => parseList(v)?.filter(isAppRedirectUri) },

  { env: 'API_KEY', path: 'security.apiKey', parse: s },
  { env: 'JWT_SECRET', path: 'security.jwtSecret', parse: s },
];

export interface EnvMappingResult {
  values: DeepPartial<AppConfig>;
  /** config paths that were set, with the env var that set them */
  paths: Map<string, string>;
  /** Known variables that are present but empty – ignored (e.g. `OPENAI_API_KEY=` in a compose file). */
  empty: string[];
}

/** Convert an environment map into a partial configuration. */
export function configFromEnv(env: Env): EnvMappingResult {
  const values: Record<string, unknown> = {};
  const paths = new Map<string, string>();
  const empty: string[] = [];
  for (const m of ENV_MAPPINGS) {
    const raw = env[m.env];
    if (raw === undefined) continue;
    // An empty variable must not replace (and lock) the value configured in the web interface.
    if (!raw.trim()) {
      empty.push(m.env);
      continue;
    }
    const parsed = m.parse(raw);
    if (parsed === undefined) continue;
    set(values, m.path, parsed);
    paths.set(m.path, m.env);
  }
  // Map the shorthand RAG_CHAT_MODEL / RAG_CHAT_BASE_URL / RAG_CHAT_API_KEY onto the selected chat provider.
  const chatProviderRaw = env.RAG_CHAT_AI_PROVIDER?.trim().toLowerCase() || 'openai';
  const chatMap: Record<string, { model?: string; url?: string; key?: string }> = {
    openai: { model: 'rag.chat.openai.model', key: 'rag.chat.openai.apiKey' },
    anthropic: { model: 'rag.chat.anthropic.model', url: 'rag.chat.anthropic.baseUrl', key: 'rag.chat.anthropic.apiKey' },
    ollama: { model: 'rag.chat.ollama.model', url: 'rag.chat.ollama.url' },
    custom: { model: 'rag.chat.custom.model', url: 'rag.chat.custom.baseUrl', key: 'rag.chat.custom.apiKey' },
    azure: { model: 'rag.chat.azure.deployment', url: 'rag.chat.azure.endpoint', key: 'rag.chat.azure.apiKey' },
  };
  const target = chatMap[chatProviderRaw];
  if (target) {
    const shorthand: [string, string | undefined][] = [
      ['RAG_CHAT_MODEL', target.model],
      ['RAG_CHAT_BASE_URL', target.url],
      ['RAG_CHAT_API_KEY', target.key],
    ];
    for (const [envName, cfgPath] of shorthand) {
      if (!cfgPath) continue;
      const raw = env[envName];
      if (raw === undefined) continue;
      const val = raw.trim();
      if (!val) {
        empty.push(envName);
        continue;
      }
      set(values, cfgPath, val);
      paths.set(cfgPath, envName);
    }
  }
  return { values: values as DeepPartial<AppConfig>, paths, empty };
}
