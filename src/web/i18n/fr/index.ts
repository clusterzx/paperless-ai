/**
 * The French dictionary: English text (as in the code) → French. One file per part of the
 * interface; common.ts holds the words used everywhere (Save, Cancel, Library …).
 * Style: formal "vous", « … » quotes, the glossary in common.ts.
 */
import common from './common.js';
import settings from './settings.js';
import libraries from './libraries.js';
import shell from './shell.js';
import archive from './archive.js';
import documents from './documents.js';
import overview from './overview.js';
import prompts from './prompts.js';
import assistant from './assistant.js';
import backup from './backup.js';

export const fr: Record<string, string> = {
  ...common,
  ...settings,
  ...libraries,
  ...shell,
  ...archive,
  ...documents,
  ...overview,
  ...prompts,
  ...assistant,
  ...backup,
};
