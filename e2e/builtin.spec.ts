/**
 * End-to-end test of the built-in archive: setup without Paperless-ngx, upload, the document page,
 * trash. Runs against its own demo server (playwright.builtin.config.ts).
 */
import { devices, expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { makePdf } from '../test/helpers/pdf.js';
import { makeBarcodePdf } from '../test/helpers/barcodes.js';
import { de as germanTexts } from '../src/web/i18n/de/index.js';
import { fr as frenchTexts } from '../src/web/i18n/fr/index.js';

/** Requests as the pages of the app send them: with the header the server wants for changes (CSRF, app.ts). */
function appRequest(page: Page) {
  const headers = { 'X-Requested-With': 'Paperless-AI' };
  type Options = Parameters<Page['request']['post']>[1];
  const withHeader = (o: Options = {}) => ({ ...o, headers: { ...headers, ...(o?.headers ?? {}) } });
  return {
    post: (url: string, o?: Options) => page.request.post(url, withHeader(o)),
    put: (url: string, o?: Options) => page.request.put(url, withHeader(o)),
    patch: (url: string, o?: Options) => page.request.patch(url, withHeader(o)),
    delete: (url: string, o?: Options) => page.request.delete(url, withHeader(o)),
  };
}

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('pai-support-snoozed-until', String(Date.now() + 86_400_000)));
});

const USER = 'owner';
const PASSWORD = 'e2e-password-123';

async function login(page: Page) {
  const home = page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening|night)/ });
  await page.goto('/login');
  // Every test signs in: the sign-in rate limit can answer "retry in N seconds" – then wait and retry.
  for (let attempt = 0; attempt < 3 && page.url().endsWith('/login'); attempt++) {
    await page.fill('#username', USER);
    await page.fill('#password', PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const limited = page.getByRole('alert').filter({ hasText: /Rate limit exceeded/ });
    await expect(home.or(limited)).toBeVisible();
    if (await home.isVisible()) return;
    const seconds = Number(/retry in (\d+)/.exec((await limited.textContent()) ?? '')?.[1] ?? 30);
    await page.waitForTimeout((seconds + 1) * 1000);
  }
  await expect(home).toBeVisible();
}

test('setup wizard sets up the built-in archive', async ({ page, request }) => {
  const info = (await (await request.get('/__demo/info')).json()) as { llmUrl: string };
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  // A fresh installation can also be restored from a backup (#1076); here it is set up anew.
  await page.getByRole('button', { name: 'Restore from a backup instead' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Restore from a backup' })).toBeVisible();
  await expect(page.getByText('No backups in this folder.')).toBeVisible();
  // A backup with a damaged file is restored all the same, and the page names the document (#1180).
  await page.route('**/api/setup/backups', (route) =>
    route.fulfill({
      json: {
        dir: '/backups',
        backups: [{ name: 'paperless-ai-backup-20261228-030000.tar', bytes: 1000, createdAt: '2026-12-28T03:00:00.000Z', encrypted: false }],
        pending: false,
        uploadLimit: 1000,
      },
    }),
  );
  await page.route('**/api/setup/restore', (route) =>
    route.fulfill({
      json: {
        createdAt: '2026-12-28T03:00:00.000Z',
        version: '4.13.0',
        mode: 'builtin',
        documents: 41,
        files: 59,
        damaged: 1,
        affected: [{ id: 7, title: 'Mietvertrag' }],
        environment: [],
        restart: 'manual',
      },
    }),
  );
  await page.reload();
  await page.getByRole('button', { name: 'Restore from a backup instead' }).click();
  await expect(page.getByRole('radio')).toBeChecked();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('1 file(s) are damaged or missing in this backup')).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: '#7 Mietvertrag' })).toBeVisible();
  await page.unroute('**/api/setup/backups');
  await page.unroute('**/api/setup/restore');
  await page.reload();
  await page.getByRole('button', { name: 'Restore from a backup instead' }).click();
  await page.getByRole('button', { name: 'Set up anew instead' }).click();
  await page.getByLabel('Username').fill(USER);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByRole('radio', { name: /Built-in archive/ }).click();
  await page.getByLabel('Name of the first library').fill('Familie');
  await page.getByRole('button', { name: 'Continue' }).click();

  // No Paperless-ngx step.
  await page.getByRole('radio', { name: /OpenAI-compatible/ }).click();
  await page.getByPlaceholder('https://api.example.com/v1').fill(info.llmUrl);
  await page.getByPlaceholder('deepseek-chat').fill('mock-gpt');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  // The first prompt: whose archive it is, the language and the titles (#1083).
  await expect(page.getByRole('heading', { name: 'How should the AI write?' })).toBeVisible();
  const owners = page.getByPlaceholder('e.g. Max Mustermann, Mustermann GmbH');
  await owners.fill('Familie Muster');
  await owners.press('Enter');
  await page.getByRole('radio', { name: /Always one language/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/Built-in · library “Familie”/)).toBeVisible();
  await expect(page.getByText('Always in German')).toBeVisible();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening|night)/ })).toBeVisible();
  // The prompt of the wizard is the system prompt now.
  const settings = (await (await page.request.get('/api/settings')).json()) as {
    config: { processing: { systemPrompt: string; promptWizard: { used: boolean; owners: string[]; language: string } } };
  };
  expect(settings.config.processing.promptWizard).toMatchObject({ used: true, owners: ['Familie Muster'], language: 'fixed' });
  expect(settings.config.processing.systemPrompt).toContain('Familie Muster');
  expect(settings.config.processing.systemPrompt).toContain('in German');
});

test('uploads a document, which is stored, read and analysed', async ({ page }) => {
  await login(page);
  await page.goto('/inbox');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'stromrechnung.pdf',
    mimeType: 'application/pdf',
    buffer: makePdf([['Stadtwerke München GmbH', 'Stromrechnung Nr. SR-2024-0315', 'Gesamtbetrag: 84,20 EUR']]),
  });
  // The upload of this session: sent, stored in the background, then linked.
  const open = page.getByRole('link', { name: 'Open', exact: true });
  await expect(open).toBeVisible();
  await expect(page.getByText('1 of 1 stored')).toBeVisible();
  await open.click();
  await expect(page).toHaveURL(/\/documents\/\d+$/);
  await page.getByRole('tab', { name: 'Text' }).click();
  await expect(page.getByRole('textbox', { name: 'Text of the document' })).toHaveValue(/Stromrechnung Nr\. SR-2024-0315/);
  await page.getByRole('tab', { name: 'Activity' }).click();
  await expect(page.getByText('Added to the archive')).toBeVisible();
});

test('deletes to the trash and restores', async ({ page }) => {
  await login(page);
  await page.goto('/documents');
  await page
    .getByRole('link')
    .filter({ hasText: /SR-2024-0315|stromrechnung/i })
    .first()
    .click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/documents$/);
  await page.goto('/trash');
  await expect(page.getByText(/deleted/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Restore', exact: true }).first().click();
  await expect(page.getByText('The trash is empty')).toBeVisible();
});

test('adds a version, compares the texts, switches back with undo', async ({ page }) => {
  await login(page);
  await page.goto('/documents');
  await page
    .getByRole('link')
    .filter({ hasText: /SR-2024-0315|stromrechnung/i })
    .first()
    .click();
  await page.getByRole('tab', { name: /^Versions/ }).click();
  await page.getByLabel('File of the new version').setInputFiles({
    name: 'stromrechnung-korrigiert.pdf',
    mimeType: 'application/pdf',
    buffer: makePdf([['Stadtwerke München GmbH', 'Stromrechnung Nr. SR-2024-0315 (Korrektur)', 'Gesamtbetrag: 79,90 EUR']]),
  });
  await page.getByLabel('Comment (optional)').fill('korrigierte Rechnung');
  await page.getByRole('button', { name: 'Add version' }).click();
  await expect(page.getByText('korrigierte Rechnung')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Versions (2)' })).toBeVisible();

  await page.getByRole('button', { name: 'Compare' }).click();
  const diff = page.getByLabel('Text differences');
  await expect(diff).toContainText('79,90 EUR');
  await expect(diff).toContainText('84,20 EUR');

  // The new version is undone from the activity: version 1 is current again.
  await page.getByRole('tab', { name: 'Activity' }).click();
  const added = page.getByRole('listitem').filter({ hasText: 'New version' });
  await added.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Undo' }).click();
  await expect(added.getByText('undone')).toBeVisible();
  await page.getByRole('tab', { name: 'Text' }).click();
  await expect(page.getByRole('textbox', { name: 'Text of the document' })).toHaveValue(/84,20 EUR/);
});

test('creates a library and adds a member with a role', async ({ page }) => {
  await login(page);
  // A second account to add as a member.
  expect(
    (await appRequest(page).post('/api/users', { data: { username: 'kim', password: 'kim-password-123', role: 'member' } })).ok(),
  ).toBe(true);
  await page.goto('/libraries');
  await expect(page.getByText('Familie')).toBeVisible();
  await page.getByRole('button', { name: 'New library' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Verein');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('dialog', { name: 'Verein' })).toBeVisible();
  await page.getByRole('tab', { name: 'Members' }).click();
  await page.getByLabel('Add').selectOption({ label: 'kim' });
  await page.getByLabel('Role', { exact: true }).selectOption('editor');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Save members' }).click();
  await expect(page.getByText('Members saved')).toBeVisible();
  await expect(page.getByLabel('Role of kim')).toHaveValue('editor');
});

test('sets the default library for uploads and limits an API key to a library', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=account');
  await page.getByLabel('Default library').selectOption({ label: 'Verein' });
  await expect(page.getByText('Default library saved')).toBeVisible();
  await page.goto('/inbox');
  await expect(page.getByLabel('Library').locator('option').first()).toHaveText('Default (Verein)');

  await page.goto('/settings?tab=keys');
  await page.getByRole('button', { name: 'New key' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Scanner');
  await dialog.getByLabel('Upload documents').check();
  await dialog.getByLabel('Familie').check();
  await dialog.getByRole('button', { name: 'Create key' }).click();
  await expect(dialog.getByText('Copy the key now')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  const row = page.getByRole('listitem').filter({ hasText: 'Scanner' });
  await expect(row.getByText('Familie')).toBeVisible();
  // Back to the oldest library, so the following tests upload where they expect.
  await page.goto('/settings?tab=account');
  await page.getByLabel('Default library').selectOption({ index: 0 });
  await expect(page.getByText('Default library saved')).toBeVisible();
});

test('copies the key and the agent configuration on plain HTTP, too', async ({ page }) => {
  // Browsers leave out navigator.clipboard on http://<address in the home network>.
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await login(page);
  await page.goto('/settings?tab=keys');
  await page.getByRole('button', { name: 'New key' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Agent');
  await dialog.getByRole('button', { name: 'AI agent, reading' }).click();
  await dialog.getByRole('button', { name: 'Create key' }).click();
  await expect(dialog.getByText('Copy the key now')).toBeVisible();
  const key = await dialog.getByRole('textbox').first().inputValue();

  const copied: string[] = [];
  for (const i of [0, 1, 2]) {
    const button = dialog.getByRole('button', { name: 'Copy', exact: true }).nth(i);
    await button.click();
    await expect(page.getByText('Copied', { exact: true }).last()).toBeVisible();
    await expect(button).toBeFocused();
    await page.evaluate("document.body.appendChild(Object.assign(document.createElement('textarea'), { id: 'pasted' })).focus()");
    await page.keyboard.press('ControlOrMeta+V');
    copied.push(await page.locator('#pasted').inputValue());
    await page.locator('#pasted').evaluate((el) => el.remove());
  }
  expect(copied[0]).toBe(key);
  expect(JSON.parse(copied[1]!).mcpServers['paperless-ai'].headers.Authorization).toBe(`Bearer ${key}`);
  expect(JSON.parse(copied[2]!).mcpServers['paperless-ai'].env.PAPERLESS_AI_API_KEY).toBe(key);
  await dialog.getByRole('button', { name: 'Done' }).click();
});

test('builds a workflow on the canvas, tests it and runs it on a document', async ({ page }) => {
  await login(page);
  await page.goto('/workflows/new');
  await page.getByLabel('Name', { exact: true }).fill('Strom markieren');
  // A workflow without branches can also be shown as a list.
  await page.getByRole('button', { name: 'List' }).click();
  await expect(page.getByRole('region', { name: 'Then' })).toBeVisible();
  await page.getByRole('button', { name: 'Canvas' }).click();

  // The trigger: a click on the node opens its settings.
  const settings = page.getByRole('complementary', { name: 'Settings of the step' });
  await page.locator('.react-flow__node').filter({ hasText: 'Trigger' }).click();
  await settings.getByLabel('Trigger', { exact: true }).selectOption('manual');
  // "+" at its output: an if/else with a text condition.
  await page.getByRole('button', { name: 'Add a step after Trigger' }).click();
  await page.getByRole('complementary', { name: 'Add a step' }).getByRole('button', { name: 'If / else' }).click();
  await settings.getByLabel('Condition to add').selectOption('text');
  await settings.getByRole('button', { name: 'Add condition' }).click();
  await settings.getByLabel('Text contains').fill('Stadtwerke');
  // "+" at its "yes" output: add a tag.
  await page.getByRole('button', { name: 'Add a step after If / else (yes)' }).click();
  await page.getByRole('complementary', { name: 'Add a step' }).getByRole('button', { name: 'Add tags' }).click();
  await settings.getByRole('combobox', { name: 'Add…' }).fill('Energie');
  await settings.getByRole('combobox', { name: 'Add…' }).press('Enter');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);

  // Dry run: nothing is written, the planned change is shown, and on the nodes what ran.
  await page.getByRole('button', { name: 'Test with a document' }).click();
  await page
    .getByRole('dialog')
    .getByText(/SR-2024-0315|stromrechnung/i)
    .first()
    .click();
  await expect(page.getByText('The workflow applies')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Add tags Energie')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.react-flow__node').getByLabel('ran')).toHaveCount(2);

  await page.getByRole('button', { name: 'Save workflow' }).click();
  await expect(page.getByText('Workflow saved')).toBeVisible();
  await page.goto('/workflows');
  await expect(page.getByRole('link', { name: /Strom markieren/ })).toBeVisible();

  // Run it from the document page.
  await page.goto('/documents');
  await page
    .getByRole('link')
    .filter({ hasText: /SR-2024-0315|stromrechnung/i })
    .first()
    .click();
  await page.getByRole('button', { name: 'Workflow', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('listitem')
    .filter({ hasText: 'Strom markieren' })
    .getByRole('button', { name: 'Run' })
    .click();
  await expect(page.getByText(/started for 1 document/)).toBeVisible();
  await page.getByRole('tab', { name: 'Activity' }).click();
  await expect(page.getByText('Workflow “Strom markieren” ran')).toBeVisible({ timeout: 15_000 });
});

test('starts a workflow from a template and stores a credential', async ({ page }) => {
  await login(page);
  await page.goto('/workflows');
  await page.getByRole('button', { name: 'From a template' }).click();
  await page
    .getByRole('dialog')
    .getByRole('listitem')
    .filter({ hasText: 'Tag documents from another system' })
    .getByRole('button', { name: 'Use this template' })
    .click();
  await expect(page).toHaveURL(/\/workflows\/new\?template=webhook-tags/);
  // Trigger, "for each" and the tag step, connected.
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  // Dragging a node: every node stays drawn while it moves, and the node stays where it was dropped.
  // (The e2e code has no DOM types: the browser's getComputedStyle is reached through globalThis.)
  type Styles = { getComputedStyle: (e: unknown) => { visibility: string } };
  const hiddenNodes = () =>
    page
      .locator('.react-flow__node')
      .evaluateAll((els) => els.filter((e) => (globalThis as unknown as Styles).getComputedStyle(e).visibility === 'hidden').length);
  const tagNode = page.locator('.react-flow__node').filter({ hasText: 'Add the tag' });
  const box = (await tagNode.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 20);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(box.x + box.width / 2 + i * 4, box.y + 20 + i * 10);
    expect(await hiddenNodes()).toBe(0);
  }
  await page.mouse.up();
  const moved = (await tagNode.boundingBox())!;
  expect(Math.round(moved.y - box.y)).toBeGreaterThan(80);
  await page.getByLabel('Name', { exact: true }).fill('Tags von außen');
  expect(await hiddenNodes()).toBe(0);
  await page.getByRole('button', { name: 'Save workflow' }).click();
  await expect(page.getByText('Workflow saved')).toBeVisible();
  // The address of the incoming webhook is shown on the trigger.
  await page
    .locator('.react-flow__node')
    .filter({ has: page.getByText('Trigger', { exact: true }) })
    .click();
  await expect(page.getByRole('complementary', { name: 'Settings of the step' }).getByRole('textbox').first()).toHaveValue(
    /\/api\/hooks\/workflows\/[\w-]{32,}$/,
  );

  // A credential: stored without showing its secret again.
  await page.goto('/settings?tab=notifications');
  const card = page.locator('section').filter({ hasText: 'Workflows: credentials' });
  await card.getByRole('button', { name: 'Add' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('ERP');
  await page.getByRole('dialog').getByLabel('Token or key').fill('erp-secret-token');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Credential saved')).toBeVisible();
  await expect(card.getByText('ERP', { exact: true })).toBeVisible();
  await expect(page.getByText('erp-secret-token')).toHaveCount(0);
});

test('the dashboard follows new documents without a reload', async ({ page }) => {
  await login(page);
  const tile = page.getByText(/^\d+ of \d+ documents$/);
  await expect(tile).toBeVisible();
  const before = Number(/of (\d+)/.exec((await tile.textContent()) ?? '')?.[1]);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: {
        name: 'wasserrechnung.pdf',
        mimeType: 'application/pdf',
        buffer: makePdf([['Stadtwerke Wasserrechnung 2024', 'Betrag: 31,50 EUR']]),
      },
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  // The tiles used to be reloaded only every minute while the processing card counted live.
  await expect(tile).toHaveText(new RegExp(`^${before + 1} of ${before + 1} documents$`), { timeout: 15_000 });
});

test('shows a correspondent the AI created after the lists were loaded', async ({ page }) => {
  await login(page);
  // Open a document: the app loads (and caches) the lists of tags and correspondents.
  const list = (await (await page.request.get('/api/documents?pageSize=1')).json()) as { results: { id: number }[] };
  await page.goto(`/documents/${list.results[0].id}`);
  await expect(page.getByLabel('Correspondent')).toBeVisible();
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: {
        name: 'bfj.pdf',
        mimeType: 'application/pdf',
        buffer: makePdf([['Bundesamt für Justiz', 'Zahlungsbestätigung über 13,00 EUR']]),
      },
    },
  });
  const id = ((await res.json()) as { results: { documentId: number }[] }).results[0].documentId;
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/documents/${id}`)).json()) as { correspondent: number | null }).correspondent,
      { timeout: 15_000 },
    )
    .not.toBeNull();
  // Within the app (no reload): the cached lists do not know the new correspondent yet.
  await page.evaluate(`history.pushState(null, '', '/documents/${id}'); dispatchEvent(new PopStateEvent('popstate'));`);
  await expect(page.getByLabel('Correspondent')).toHaveValue('Bundesamt für Justiz');
});

test('finds duplicate correspondents and merges them under one name', async ({ page }) => {
  await login(page);
  for (const name of ['ADAC Versicherung', 'ADAC Versicherung AG', 'Stadtwerke Bonn', 'Stadtwerke Essen']) {
    const res = await appRequest(page).post('/api/correspondents', { data: { name } });
    expect(res.ok(), `${name}: ${await res.text()}`).toBe(true);
  }
  await page.goto('/metadata?kind=correspondents');
  await page.getByRole('button', { name: 'Find duplicates' }).click();
  await expect(page.getByText('ADAC Versicherung AG · 0')).toBeVisible();
  await expect(page.getByLabel('Name for ADAC Versicherung, ADAC Versicherung AG')).toHaveValue('ADAC Versicherung');
  // Different Stadtwerke are no duplicates.
  await expect(page.getByText(/Stadtwerke Bonn · /)).toHaveCount(0);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText(/Merged into “ADAC Versicherung”/)).toBeVisible();
  await expect(page.getByText('No duplicates found')).toBeVisible();
  await expect(page.locator('li').filter({ hasText: /^ADAC Versicherung AG/ })).toHaveCount(0);
});

test('merges selected duplicates in one go and keeps a report (#1143)', async ({ page }) => {
  await login(page);
  for (const name of ['Telekom', 'Telekom AG', 'Vodafone', 'Vodafone GmbH', 'Allianz', 'Allianz SE']) {
    const res = await appRequest(page).post('/api/correspondents', { data: { name } });
    expect(res.ok(), `${name}: ${await res.text()}`).toBe(true);
  }
  await page.goto('/metadata?kind=correspondents');
  await page.getByRole('button', { name: 'Find duplicates' }).click();
  await expect(page.getByLabel('Select Telekom, Telekom AG')).toBeVisible();
  // Select all, then leave one out; one group gets another name.
  await page.getByLabel(/^Select all \(\d+\)$/).check();
  await page.getByLabel('Select Allianz, Allianz SE').uncheck();
  await page.getByLabel('Name for Vodafone, Vodafone GmbH').fill('Vodafone Deutschland');
  await page.getByRole('button', { name: /^Merge selected \(2\)$/ }).click();
  // The list of planned merges before anything changes.
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Merge 2 selected group(s)?')).toBeVisible();
  await expect(dialog.getByText('Telekom, Telekom AG →')).toBeVisible();
  await expect(dialog.getByText('Vodafone, Vodafone GmbH →')).toContainText('Vodafone Deutschland');
  await expect(dialog.getByText(/Allianz/)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();

  // The report: each group with its target and a link to its documents; it stays after a reload.
  const report = page.getByRole('region', { name: 'Report of the last merge' });
  await expect(report.getByText('2 group(s) merged, 0 document(s) changed')).toBeVisible();
  await expect(report.getByText('Vodafone, Vodafone GmbH →')).toContainText('Vodafone Deutschland');
  await expect(report.getByRole('link', { name: 'Show its documents' })).toHaveCount(2);
  await expect(page.getByLabel('Select Allianz, Allianz SE')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Find duplicates' }).click();
  await expect(page.getByRole('region', { name: 'Report of the last merge' }).getByText(/Telekom, Telekom AG →/)).toBeVisible();
  const names = ((await (await page.request.get('/api/correspondents')).json()) as { name: string }[]).map((c) => c.name);
  expect(names).toEqual(expect.arrayContaining(['Telekom', 'Vodafone Deutschland', 'Allianz', 'Allianz SE']));
  expect(names).not.toContain('Telekom AG');
  expect(names).not.toContain('Vodafone GmbH');

  // "Not the same" for the selection; the report can be hidden.
  await page.getByLabel('Select Allianz, Allianz SE').check();
  await page.getByRole('button', { name: /^Not the same \(1\)$/ }).click();
  await expect(page.getByText('1 suggestion(s) marked as not the same')).toBeVisible();
  await expect(page.getByLabel('Select Allianz, Allianz SE')).toHaveCount(0);
  await page.getByRole('button', { name: 'Hide report' }).click();
  await expect(page.getByRole('region', { name: 'Report of the last merge' })).toHaveCount(0);
});

test('searches with tag:, title: … and completes names', async ({ page }) => {
  await login(page);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: { name: 'urlaub.pdf', mimeType: 'application/pdf', buffer: makePdf([['Buchungsbestätigung Ferienhaus Ostsee']]) },
      tags: 'Urlaubsreise',
      skipAnalysis: 'true',
      title: 'Ferienhaus Ostsee',
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  await page.goto('/documents');
  const box = page.getByRole('combobox', { name: 'Search documents' });
  // A key is offered while typing it …
  await box.fill('corr');
  await expect(page.getByRole('option', { name: /correspondent:/ })).toBeVisible();
  // … and names after it.
  await box.fill('tag:urlaub');
  await page.getByRole('option', { name: /Urlaubsreise/ }).click();
  await expect(box).toHaveValue('tag:Urlaubsreise ');
  await expect(page.getByLabel('Search understood as')).toContainText('tag:Urlaubsreise');
  await expect(page.getByText('Ferienhaus Ostsee').first()).toBeVisible();
  await expect(page.getByText('Stromrechnung')).toHaveCount(0);
  // A name that does not exist says so.
  await box.fill('tag:gibtesnicht');
  await expect(page.getByLabel('Search understood as')).toContainText('No tag “gibtesnicht”');
});

test('shows a monetary field as amount and currency and saves it in the stored form', async ({ page }) => {
  await login(page);
  const list = (await (await page.request.get('/api/documents?limit=1')).json()) as {
    results: { id: number; library_id: number }[];
  };
  const doc = list.results[0];
  expect(
    (
      await appRequest(page).post('/api/custom-fields', {
        data: { name: 'Rechnungssumme', dataType: 'monetary', currency: 'EUR', libraryId: doc.library_id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await appRequest(page).patch(`/api/documents/${doc.id}`, {
        data: { customFields: [{ field_name: 'Rechnungssumme', value: 'EUR134.89' }] },
      })
    ).ok(),
  ).toBe(true);

  await page.goto(`/documents/${doc.id}`);
  const amount = page.getByLabel('Rechnungssumme', { exact: true });
  await expect(amount).toHaveValue('134.89'); // the browser's notation (en-US here), not "EUR134.89"
  await expect(page.getByLabel('Currency of Rechnungssumme')).toHaveValue('EUR');
  await amount.fill('150,5'); // German notation is understood as well
  await page.getByLabel('Currency of Rechnungssumme').selectOption('USD');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  const saved = (await (await page.request.get(`/api/documents/${doc.id}`)).json()) as { custom_fields: { value: unknown }[] };
  expect(saved.custom_fields.map((f) => f.value)).toContain('USD150.50');
  await page.reload();
  await expect(page.getByLabel('Rechnungssumme', { exact: true })).toHaveValue('150.50');
  await expect(page.getByLabel('Currency of Rechnungssumme')).toHaveValue('USD');
});

test('sorts tags by name and by number of documents', async ({ page }) => {
  await login(page);
  for (const [name, text] of [
    ['mmm-sort', 'Sortiertest eins'],
    ['mmm-sort,zzz-sort', 'Sortiertest zwei'],
  ]) {
    const res = await appRequest(page).post('/api/documents/upload', {
      multipart: {
        file: { name: `${text}.pdf`, mimeType: 'application/pdf', buffer: makePdf([[text]]) },
        tags: name,
        skipAnalysis: 'true',
      },
    });
    expect(res.ok(), await res.text()).toBe(true);
  }
  expect((await appRequest(page).post('/api/tags', { data: { name: 'aaa-sort' } })).ok()).toBe(true);
  await page.goto('/metadata?kind=tags');
  await page.getByLabel('Find').fill('-sort');
  const order = async () =>
    await page
      .getByRole('checkbox', { name: /^Select .*-sort$/ })
      .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')!.replace('Select ', '')));
  await expect.poll(order).toEqual(['aaa-sort', 'mmm-sort', 'zzz-sort']);
  await page.getByRole('button', { name: /^Sort by name/ }).click();
  await expect.poll(order).toEqual(['zzz-sort', 'mmm-sort', 'aaa-sort']);
  await page.getByRole('button', { name: /^Sort by number of documents/ }).click();
  await expect.poll(order).toEqual(['mmm-sort', 'zzz-sort', 'aaa-sort']); // most used first
  await page.getByRole('button', { name: /^Sort by number of documents/ }).click();
  await expect.poll(order).toEqual(['aaa-sort', 'zzz-sort', 'mmm-sort']);
  // kept after a reload
  await page.reload();
  await page.getByLabel('Find').fill('-sort');
  await expect.poll(order).toEqual(['aaa-sort', 'zzz-sort', 'mmm-sort']);
  // select all shown
  await page.getByRole('checkbox', { name: 'Select all shown' }).check();
  await expect(page.getByRole('button', { name: 'Merge 3' })).toBeVisible();
});

test('names the libraries in the filter of the document list', async ({ page }) => {
  await login(page);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: { name: 'verein.pdf', mimeType: 'application/pdf', buffer: makePdf([['Protokoll der Mitgliederversammlung']]) },
      library: 'Verein',
      skipAnalysis: 'true',
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  await page.goto('/documents');
  const filter = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Library' }) });
  await expect(filter.getByText('Verein', { exact: true })).toBeVisible();
  await expect(filter.getByText('Familie', { exact: true })).toBeVisible();
  await expect(filter.getByText(/^Library \d+$/)).toHaveCount(0);

  // A filter that leaves no document of a library keeps the library in the filter (with 0), so the
  // filters do not jump: here a tag only documents of "Familie" have.
  const meta = (await (await page.request.get('/api/metadata')).json()) as { tags: { id: number; name: string }[] };
  const familyTag = meta.tags.find((tag) => tag.name === 'mmm-sort')!;
  await page.goto(`/documents?tags=${familyTag.id}`);
  await expect(page.getByText('2 documents match')).toBeVisible();
  const verein = filter.getByRole('button', { name: /^Verein/ });
  await expect(verein).toBeVisible();
  await expect(verein).toContainText('0');
  await expect(filter.getByText('Familie', { exact: true })).toBeVisible();
});

test('puts the filters on top as dropdowns and keeps that and the tile size (#1113, #1114)', async ({ page }) => {
  await login(page);
  await page.goto('/documents');
  await page.getByRole('button', { name: 'Filters on top' }).click();
  const bar = page.getByRole('toolbar', { name: 'Filters' });
  await bar.getByRole('button', { name: /^Tags/ }).click();
  const tags = page.getByRole('dialog', { name: 'Tags' });
  await tags.getByRole('button', { name: /^zzz-sort/ }).click();
  await page.keyboard.press('Escape');
  await expect(tags).toBeHidden();
  await expect(page.getByText('1 document match')).toBeVisible();
  await expect(bar.getByRole('button', { name: /^Tags/ })).toContainText('1');

  // A second click on a tag excludes it (documents without it), a third removes it again.
  await bar.getByRole('button', { name: /^Tags/ }).click();
  await tags.getByRole('button', { name: /^zzz-sort/ }).click();
  await expect(tags.getByRole('button', { name: 'zzz-sort: excluded' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/tagsNone=\d+/);
  // Also above the list, as a struck-through chip.
  await expect(page.locator('span[title="Excluded: documents without zzz-sort"]')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sortiertest eins' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sortiertest zwei' })).toHaveCount(0);
  await tags.getByRole('button', { name: 'zzz-sort: excluded' }).click();
  await expect(tags.getByRole('button', { name: /^zzz-sort/ })).toHaveAttribute('aria-pressed', 'false');
  await expect(page).not.toHaveURL(/tagsNone=/);
  await tags.getByRole('button', { name: /^zzz-sort/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('1 document match')).toBeVisible();

  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  const tile = page.getByRole('article', { name: 'Sortiertest zwei' });
  await page.getByRole('button', { name: 'Large tiles' }).click();
  await expect(tile.getByText('mmm-sort')).toBeVisible();
  // A click on a tag of a tile filters by it (#1120); the title still opens the document.
  await page.getByRole('button', { name: 'Clear all' }).click();
  await tile.getByRole('button', { name: 'Filter by mmm-sort' }).click();
  await expect(page.getByText('2 documents match')).toBeVisible();
  await expect(tile.getByRole('link', { name: 'Sortiertest zwei' })).toHaveAttribute('href', /^\/documents\/\d+$/);
  await page.getByRole('button', { name: 'Small tiles' }).click();
  await expect(tile.getByText('mmm-sort')).toHaveCount(0);

  // Both kept in this browser after a reload, and the grid also when the documents are opened
  // again without it in the address (e.g. from the sidebar); no side panel meanwhile.
  await page.goto('/documents');
  await expect(page.getByRole('toolbar', { name: 'Filters' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Small tiles' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('aside').getByRole('heading', { name: 'Tags' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Filters on the left' }).click();
  await expect(page.getByRole('toolbar', { name: 'Filters' })).toBeHidden();
  await expect(page.locator('aside').getByRole('heading', { name: 'Tags' })).toBeVisible();
});

test('keeps the filters on top while scrolling, unless unpinned (#1151)', async ({ page }) => {
  await login(page);
  // Small enough that the list scrolls.
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto('/documents?view=table');
  await page.getByRole('button', { name: 'Filters on top' }).click();
  const pin = page.getByRole('button', { name: 'Let the filters scroll with the list' });
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  const bar = page.getByRole('toolbar', { name: 'Filters' });
  const main = page.locator('main');
  const scrollDown = async () => {
    await main.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  };
  /** Whether the filter row is within the visible part of the page. */
  const barInView = async () => {
    const [b, m] = await Promise.all([bar.boundingBox(), main.boundingBox()]);
    return Boolean(b && m && b.y >= m.y - 1 && b.y + b.height <= m.y + m.height);
  };
  await scrollDown();
  await expect.poll(barInView).toBe(true);
  await expect(page.getByRole('combobox', { name: /Search/ }).first()).toBeInViewport();

  // Unpinned: it scrolls away with the list; kept after a reload.
  await main.evaluate((el) => el.scrollTo(0, 0));
  await pin.click();
  await expect(page.getByRole('button', { name: 'Keep the filters on top while scrolling' })).toHaveAttribute('aria-pressed', 'false');
  await scrollDown();
  await expect.poll(barInView).toBe(false);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Keep the filters on top while scrolling' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Keep the filters on top while scrolling' }).click();
  // With the filters on the left there is nothing to pin.
  await page.getByRole('button', { name: 'Filters on the left' }).click();
  await expect(page.getByRole('button', { name: /Keep the filters on top|Let the filters scroll/ })).toHaveCount(0);
});

test('filters by any or all tags, adds a second correspondent, shows every filter and keeps the search box in step (#1164, #1165)', async ({ page }) => {
  await login(page);
  for (const [text, tags, correspondent] of [
    ['Filtertest eins', 'ft-rot', 'FT Alpha'],
    ['Filtertest zwei', 'ft-rot,ft-blau', 'FT Beta'],
    ['Filtertest drei', 'ft-blau', 'FT Beta'],
  ]) {
    const res = await appRequest(page).post('/api/documents/upload', {
      multipart: {
        file: { name: `${text}.pdf`, mimeType: 'application/pdf', buffer: makePdf([[text]]) },
        tags,
        correspondent,
        skipAnalysis: 'true',
      },
    });
    expect(res.ok(), await res.text()).toBe(true);
  }
  await page.goto('/documents?view=table&q=Filtertest');
  const panel = page.locator('aside');
  const chips = page.getByRole('group', { name: 'Filters in use' });
  await expect(page.getByText('3 documents match')).toBeVisible();

  // Two tags: any of them, or with the switch all of them.
  await panel.getByRole('button', { name: /^ft-rot/ }).click();
  await panel.getByRole('button', { name: /^ft-blau/ }).click();
  await expect(page.getByText('3 documents match')).toBeVisible();
  await expect(chips.getByText('or', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'All tags' }).click();
  await expect(page).toHaveURL(/tagsAll=/);
  await expect(page.getByText('1 document match')).toBeVisible();
  await expect(chips.getByText('and', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Any tag' }).click();
  await expect(page.getByText('3 documents match')).toBeVisible();

  // A correspondent chosen: the other one keeps its count and can be added.
  await panel.getByRole('button', { name: /^FT Alpha/ }).click();
  await expect(page.getByText('1 document match')).toBeVisible();
  await expect(panel.getByRole('button', { name: /^FT Beta\s*2$/ })).toBeVisible();
  await panel.getByRole('button', { name: /^FT Beta/ }).click();
  await expect(page.getByText('3 documents match')).toBeVisible();
  // One chip each, with its own x.
  const alpha = chips.locator('span', { hasText: /^FT Alpha$/ });
  await expect(alpha).toBeVisible();
  await expect(chips.locator('span', { hasText: /^FT Beta$/ })).toBeVisible();
  await alpha.getByRole('button', { name: 'Remove filter' }).click();
  await expect(page.getByText('2 documents match')).toBeVisible();

  // "Clear all" also empties the search box (before, the text stayed there).
  const search = page.getByRole('combobox', { name: 'Search documents' });
  await expect(search).toHaveValue('Filtertest');
  await chips.getByRole('button', { name: 'Clear all' }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(search).toHaveValue('');
  // The x empties it at once.
  await search.fill('Filtertest');
  await expect(page).toHaveURL(/q=Filtertest/);
  await page.getByRole('button', { name: 'Clear the search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page).not.toHaveURL(/q=/);

  // A filter from a link or a saved view has its chip too: here a library.
  const libraries = (await (await page.request.get('/api/libraries')).json()) as { id: number; name: string }[];
  const verein = libraries.find((l) => l.name === 'Verein')!;
  await page.goto(`/documents?library=${verein.id}`);
  await expect(chips.getByText('Library', { exact: true })).toBeVisible();
  await expect(chips.locator('span', { hasText: /^Verein$/ })).toBeVisible();
});

test('renames, hides and deletes a saved view (#1171)', async ({ page }) => {
  await login(page);
  await page.goto('/documents?view=table&q=Filtertest');
  await expect(page.getByText('3 documents match')).toBeVisible();
  page.once('dialog', (d) => void d.accept('Meine Filter'));
  await page.getByRole('button', { name: 'Save view' }).click();
  const sidebar = page.getByRole('navigation', { name: 'Main' });
  const main = page.locator('main');
  await expect(sidebar.getByRole('link', { name: 'Meine Filter' })).toBeVisible();

  // Renamed in the sidebar: there and above the list.
  await sidebar.getByRole('link', { name: 'Meine Filter' }).hover();
  await sidebar.getByRole('button', { name: 'Edit the view Meine Filter' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit view' });
  await dialog.getByLabel('Name').fill('Filterprobe');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(sidebar.getByRole('link', { name: 'Filterprobe' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Filterprobe', exact: true })).toBeVisible();
  await expect(page.getByText('Meine Filter')).toHaveCount(0);

  // Out of the sidebar, still above the list, from where it is deleted.
  await main.getByRole('button', { name: 'Edit the view Filterprobe' }).click();
  await dialog.getByRole('switch', { name: 'Show in the sidebar' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(sidebar.getByRole('link', { name: 'Filterprobe' })).toHaveCount(0);
  await main.getByRole('button', { name: 'Filterprobe', exact: true }).click();
  await expect(page).toHaveURL(/q=Filtertest/);
  await main.getByRole('button', { name: 'Edit the view Filterprobe' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete the view “Filterprobe”?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(main.getByRole('button', { name: 'Filterprobe', exact: true })).toHaveCount(0);
  await expect(page.getByText('3 documents match')).toBeVisible();
});

test('finds documents by their ids in the playground (#1169)', async ({ page }) => {
  await login(page);
  const list = (await (await page.request.get('/api/documents?q=Filtertest&sort=title')).json()) as { results: { id: number; title: string }[] };
  const [drei, eins] = list.results;
  await page.goto('/playground');
  const search = page.getByRole('textbox', { name: 'Search documents' });
  await search.fill(`${eins.id}, #${drei.id}`);
  await expect(page.getByText(eins.title, { exact: true })).toBeVisible();
  await expect(page.getByText(drei.title, { exact: true })).toBeVisible();
  await expect(page.getByText('Filtertest zwei', { exact: true })).toHaveCount(0);
  await search.fill(`#${eins.id}`);
  await expect(page.getByText(drei.title, { exact: true })).toHaveCount(0);
  await expect(page.getByText(eins.title, { exact: true })).toBeVisible();
});

test('folds the sidebar to its icons and keeps that', async ({ page }) => {
  await login(page);
  await page.goto('/documents');
  await page.getByRole('button', { name: 'Collapse the sidebar' }).click();
  const expand = page.getByRole('button', { name: 'Expand the sidebar' });
  await expect(expand).toBeVisible();
  // The names stay for screen readers and as tooltips; the links still work.
  const inbox = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Inbox' });
  await expect(inbox).toHaveAttribute('title', 'Inbox');
  await inbox.click();
  await expect(page).toHaveURL(/\/inbox$/);
  await page.reload();
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(page.getByRole('button', { name: 'Collapse the sidebar' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Inbox', { exact: true })).toBeVisible();
});

test('sets a profile picture that shows in the account menu and removes it', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=account');
  // A photo-sized PNG – the server makes a 256×256 WebP of it.
  const png = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#2f6fd6' } })
    .png()
    .toBuffer();
  const answer = page.waitForResponse((r) => r.url().endsWith('/api/account/avatar') && r.request().method() === 'PUT');
  await page.getByLabel('Choose a profile picture').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png });
  const res = await answer;
  expect(res.status(), await res.text()).toBe(200);
  await expect(page.getByText('Profile picture saved')).toBeVisible();
  const menu = page.getByRole('button', { name: /Account & appearance/ });
  await expect(menu.locator('img')).toHaveAttribute('src', /^\/api\/users\/\d+\/avatar\?v=[0-9a-f]{12}$/);
  await expect
    .poll(async () => menu.locator('img').evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth))
    .toBe(256);
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('Profile picture removed')).toBeVisible();
  await expect(menu.locator('img')).toHaveCount(0);
});

test('switches to bold & high contrast, kept with the account, and shows tags in colour (#1116)', async ({ page, browser }) => {
  await login(page);
  await page.goto('/documents');
  // Tags in their colour, in every style: a filled chip with readable text.
  const chip = page.locator('td').getByText('zzz-sort', { exact: true }).first();
  // rgb(…), not the transparent rgba(0, 0, 0, 0) of a plain badge
  await expect(chip).toHaveCSS('background-color', /^rgb\(/);

  await page.getByRole('button', { name: /Account & appearance/ }).click();
  const toggle = page.getByRole('switch', { name: /^Bold & high contrast/ });
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high');
  await expect.poll(async () => (await (await page.request.get('/api/session')).json()).user.contrast).toBe('high');
  // Another browser of the same account gets it too.
  const other = await browser.newContext();
  const second = await other.newPage();
  await login(second);
  await expect(second.locator('html')).toHaveAttribute('data-contrast', 'high');
  await other.close();

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Account & appearance/ }).click();
  await page.getByRole('switch', { name: /^Bold & high contrast/ }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-contrast', 'high');
  await expect.poll(async () => (await (await page.request.get('/api/session')).json()).user.contrast).toBe('standard');
});

test('sets the own display name under Account', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=account');
  await page.getByLabel('Display name').fill('Erika Muster');
  await page.getByLabel('E-mail').fill('erika@example.com');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile saved')).toBeVisible();
  // The account menu and the greeting use it at once.
  await expect(page.getByRole('button', { name: /Account & appearance/ })).toContainText('Erika Muster');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: /, Erika Muster$/ })).toBeVisible();
  // Empty again: the user name is shown.
  await page.goto('/settings?tab=account');
  await page.getByLabel('Display name').fill('');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('button', { name: /Account & appearance/ })).toContainText(USER);
});

test('downloads the selected documents as one ZIP file', async ({ page }) => {
  await login(page);
  await page.goto('/documents?view=list');
  const select = page.getByRole('button', { name: 'Select', exact: true });
  await expect(select.first()).toBeVisible();
  await select.nth(0).click();
  await select.nth(1).click();
  await expect(page.getByText('2 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Download 2 documents' });
  await dialog.getByLabel('Files').selectOption('original');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download ZIP' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^documents-\d{4}-\d{2}-\d{2}\.zip$/);
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  const zip = Buffer.concat(chunks);
  // Two entries in the central directory (end record: number of entries at offset 10).
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(zip.readUInt16LE(end + 10)).toBe(2);
});

test('selects a range with Shift+click, in the list and in the tiles (#1160)', async ({ page }) => {
  await login(page);
  for (const view of ['table', 'grid']) {
    await page.goto(`/documents?view=${view}`);
    const select = page.getByRole('button', { name: 'Select', exact: true });
    await expect(select.nth(3)).toBeVisible();
    await select.nth(0).click();
    await select.nth(3).click({ modifiers: ['Shift'] });
    await expect(page.getByText('4 selected')).toBeVisible();
    // A second Shift+click on the end of the range clears it.
    await select.nth(3).click({ modifiers: ['Shift'] });
    await expect(page.getByRole('button', { name: 'Clear selection' })).toBeHidden();
    // Upwards from the last plain click.
    await select.nth(3).click();
    await select.nth(1).click({ modifiers: ['Shift'] });
    await expect(page.getByText('3 selected')).toBeVisible();
    // Shift+click does not select the text of the page.
    expect(await page.evaluate('String(getSelection())')).toBe('');
    await page.getByRole('button', { name: 'Clear selection' }).click();
  }
});

test('goes through the documents of a list with arrows and arrow keys (#1195)', async ({ page }) => {
  await login(page);
  // Enough text for a text layer that is not read again by OCR.
  const letter = ['Sehr geehrte Damen und Herren,', 'anbei erhalten Sie den Bericht ueber die Begehung', 'des Gelaendes im vergangenen Monat.'];
  for (const [name, text] of [
    ['Kiesgrube A', 'Inhalt Nord'],
    ['Kiesgrube B', 'Inhalt Ost'],
    ['Kiesgrube C', 'Inhalt Sued'],
    ['Kiesgrube D', 'Inhalt West'],
  ]) {
    const res = await appRequest(page).post('/api/documents/upload', {
      multipart: { file: { name: `${name}.pdf`, mimeType: 'application/pdf', buffer: makePdf([[text!, ...letter]]) }, skipAnalysis: 'true' },
    });
    expect(res.ok(), await res.text()).toBe(true);
  }
  // Two documents per page; the pages after the first come only once a document is open.
  let listOpen = true;
  await page.route(/\/api\/documents\?.*limit=50/, async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('limit', '2');
    if (listOpen && url.searchParams.get('cursor')) await route.fulfill({ json: { count: null, results: [], nextCursor: url.searchParams.get('cursor') } });
    else await route.continue({ url: url.toString() });
  });
  const list = '/documents?q=kiesgrube&sort=title&view=table';
  await page.goto(list);
  await expect(page.getByText('4 documents match')).toBeVisible();
  await page.getByRole('link', { name: 'Kiesgrube B' }).click();
  listOpen = false;

  const heading = (name: string) => page.getByRole('heading', { level: 1, name });
  const next = page.getByRole('button', { name: 'Next document' });
  const previous = page.getByRole('button', { name: 'Previous document' });
  await expect(heading('Kiesgrube B')).toBeVisible();
  await expect(page.getByText('2 of 4')).toBeVisible();

  // The open tab stays; the arrow keys do the same as the buttons.
  await page.getByRole('tab', { name: 'Text' }).click();
  await page.getByRole('tab', { name: 'Text' }).blur();
  await page.keyboard.press('ArrowRight');
  await expect(heading('Kiesgrube C')).toBeVisible();
  await expect(page.getByText('3 of 4')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Text' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Text of the document')).toHaveValue(/Inhalt Sued/);
  await next.click();
  await expect(heading('Kiesgrube D')).toBeVisible();
  await expect(page.getByText('4 of 4')).toBeVisible();
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  // The button at the end keeps the focus, and the keys go on working.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(heading('Kiesgrube C')).toBeVisible();

  // Also after a reload. "Back" leads to the list, not through the documents seen.
  await page.reload();
  await expect(page.getByText('3 of 4')).toBeVisible();

  // In a field the keys move the cursor; unsaved changes are asked about.
  const title = page.getByRole('textbox', { name: 'Title' });
  await title.fill('Kiesgrube C neu');
  await title.press('ArrowLeft');
  await expect(page.getByText('3 of 4')).toBeVisible();
  await next.click();
  const dialog = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('3 of 4')).toBeVisible();
  await expect(title).toHaveValue('Kiesgrube C neu');
  await previous.click();
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(heading('Kiesgrube B')).toBeVisible();
  await expect(title).toHaveValue('Kiesgrube B');

  // A note that is not added yet must not end up at another document.
  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByLabel('New note').fill('Nur fuer B');
  await next.click();
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(heading('Kiesgrube C')).toBeVisible();
  await expect(page.getByLabel('New note')).toHaveValue('');

  // An edit that takes the document out of the search keeps its place.
  await page.getByRole('tab', { name: 'Details' }).click();
  await title.fill('Steinbruch');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(heading('Steinbruch')).toBeVisible();
  await expect(page.getByText('3 of 4')).toBeVisible();

  await page.getByRole('main').getByRole('button', { name: 'Documents' }).click();
  await expect(page).toHaveURL(new RegExp(`${list.replace('?', '\\?')}$`));

  // Opened on its own (a link, a new tab), a document has no place in a list.
  await page.getByRole('link', { name: 'Kiesgrube B' }).click();
  await expect(page.getByText('2 of 4')).toBeVisible();
  const alone = page.url();
  await page.goto('/inbox');
  await page.goto(alone);
  await expect(heading('Kiesgrube B')).toBeVisible();
  await expect(next).toHaveCount(0);
});

test('keeps a folder view of the archive with a template', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=archive');
  await page.getByRole('switch', { name: 'Keep a folder view' }).click();
  await page.getByLabel('Template').fill('{{ library }}/{{ created_year }}/{{ title }}');
  // The preview shows where the newest documents go.
  await expect(page.getByText('Example – the newest documents')).toBeVisible();
  await expect(page.locator('li', { hasText: /^Familie\/\d{4}\/.+\.pdf$/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();
  // Built in the background right after saving.
  await expect
    .poll(async () => (await (await page.request.get('/api/archive/folder-view')).json()).files, { timeout: 15_000 })
    .toBeGreaterThan(0);
  expect((await (await page.request.get('/api/archive/folder-view')).json()).problem).toBeNull();
  await expect(page.getByText(/[1-9]\d* file\(s\)/)).toBeVisible({ timeout: 15_000 });
});

test('keeps own chat and search instructions and offers a chat provider without the queue switch (#1140, #1141, #1149)', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=rag');
  const text = 'Never give an estimated amount.\nAlways answer in German.';
  const instructions = page.getByLabel('Chat instructions (optional)');
  await instructions.fill(text);
  // The rules the instructions add to.
  await page.getByText('Built-in rules of the chat').click();
  await expect(page.getByText(/Cite the excerpts you used with their number/)).toBeVisible();
  // Search instructions: for the step that turns the question into search terms (#1149).
  const search = 'Dates as DD/MM/YYYY.\nFor a balance, add "closing balance".';
  await page.getByLabel('Search instructions (optional)').fill(search);
  await page.getByText('Built-in rules of the search terms').click();
  await expect(page.getByText(/short search terms that are likely to appear in matching documents/)).toBeVisible();

  // A provider of its own for the chat: "unload when the queue is empty" is for the processing only.
  const separate = page.getByRole('switch', { name: 'Separate AI provider for the chat' });
  await separate.click();
  await page.getByRole('radio', { name: /^Ollama/ }).click();
  await expect(page.getByLabel('Keep model loaded (optional)')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Unload the model when the queue is empty' })).toHaveCount(0);
  // Off again: saving would test a chat provider that does not exist here.
  await separate.click();

  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).config.rag.chatInstructions).toBe(text);
  expect((await (await page.request.get('/api/settings')).json()).config.rag.searchInstructions).toBe(search);
  await page.reload();
  await expect(page.getByLabel('Chat instructions (optional)')).toHaveValue(text);
  await expect(page.getByLabel('Search instructions (optional)')).toHaveValue(search);

  // What each AI setting is used for, what it receives and where it goes (#1150). Here everything
  // runs on the local mock server; the embeddings use the address of the AI provider.
  const embeddings = page.getByRole('note').filter({ hasText: 'The search index of' });
  await expect(embeddings).toContainText('The text of all documents, in passages, and each question.');
  await expect(embeddings).toContainText('in your network, not to the internet');
  await expect(embeddings).toContainText('The embedding server is empty');
  await expect(page.getByRole('note').filter({ hasText: 'The answers of “Ask your archive”' })).toContainText('(The AI provider of the AI settings.)');
  await page.goto('/settings?tab=ai');
  const analysis = page.getByRole('note').filter({ hasText: 'The analysis of documents' });
  await expect(analysis).toContainText('The text of each analysed document');
  await expect(analysis).toContainText('in your network, not to the internet');
});

test('sets the storage path of the selected documents (#1122)', async ({ page }) => {
  await login(page);
  // The first two documents of the list, as the page shows them.
  const list = (await (await page.request.get('/api/documents')).json()) as { results: { id: number; library_id: number }[] };
  const [first, second] = list.results;
  const select = page.getByRole('button', { name: 'Select', exact: true });
  const openDialog = async () => {
    await page.goto('/documents?view=list');
    await expect(select.first()).toBeVisible();
    await select.nth(0).click();
    await select.nth(1).click();
    await expect(page.getByText('2 selected')).toBeVisible();
    await page.getByRole('button', { name: 'Storage path', exact: true }).click();
    return page.getByRole('dialog', { name: 'Set the storage path' });
  };
  // Without storage paths the button is there all the same, and the dialog says where they are added.
  const empty = await openDialog();
  await expect(empty.getByText(/There are no storage paths yet/)).toBeVisible();
  await expect(empty.getByRole('link', { name: 'Open the folder view settings' })).toHaveAttribute('href', '/settings?tab=archive');
  await empty.getByText('Close', { exact: true }).click();

  const created = await appRequest(page).post('/api/storage-paths', { data: { libraryId: first.library_id, name: 'Sammelordner' } });
  expect(created.ok(), await created.text()).toBe(true);
  const sp = (await created.json()) as { id: number };
  const dialog = await openDialog();
  await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await dialog.getByLabel('Storage path').selectOption({ label: 'Sammelordner' });
  await dialog.getByRole('button', { name: 'Apply' }).click();
  // A document of another library keeps its storage path and is named in the message.
  await expect(page.getByText(first.library_id === second.library_id ? 'Changed: 2 document(s)' : /^Changed: 1 failed/)).toBeVisible();
  const doc = (await (await page.request.get(`/api/documents/${first.id}`)).json()) as { storage_path: number | null };
  expect(doc.storage_path).toBe(sp.id);
  // The document page shows it.
  await page.goto(`/documents/${first.id}`);
  await expect(page.getByLabel('Storage path')).toHaveValue(String(sp.id));
});

test('turns a page of a PDF as a new version', async ({ page }) => {
  await login(page);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: {
        name: 'zwei-seiten.pdf',
        mimeType: 'application/pdf',
        buffer: makePdf([['Erste Seite des Antrags'], ['Zweite Seite des Antrags']]),
      },
      skipAnalysis: 'true',
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const id = (await res.json()).results[0].documentId as number;
  await page.goto(`/documents/${id}`);
  await page.getByRole('button', { name: 'Edit pages' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit pages' });
  await expect(dialog.getByRole('img', { name: 'Page 2' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Turn page 2 right' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved as a new version: 1 page(s) turned')).toBeVisible();
  const versions = await (await page.request.get(`/api/documents/${id}/versions`)).json();
  expect(versions[0]).toMatchObject({ version: 2, comment: '1 page(s) turned' });
});

test('tiles: page count, actions on hover; large tiles show the search match, more details and turn pages (#1127, #1128)', async ({ page }) => {
  await login(page);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: { name: 'blaettern.pdf', mimeType: 'application/pdf', buffer: makePdf([['Blaetterdokument Seite eins'], ['Seite zwei mit Quittengelee'], ['Seite drei']]) },
      skipAnalysis: 'true',
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const id = (await res.json()).results[0].documentId as number;
  expect((await appRequest(page).post(`/api/documents/${id}/notes`, { data: { text: 'Nachsehen' } })).ok()).toBe(true);

  await page.goto('/documents?view=grid&q=Quittengelee');
  await page.getByRole('button', { name: 'Large tiles' }).click();
  const tile = page.getByRole('article', { name: /blaettern/i });
  const count = tile.getByTitle('3 pages');
  await expect(count).toHaveText('3');
  // The page count sits at the bottom right of the preview, away from the logo of a letterhead (#1152).
  const preview = tile.locator('img').first();
  const inCorner = async () => {
    const [b, p] = await Promise.all([count.boundingBox(), preview.boundingBox()]);
    return Boolean(b && p && b.y > p.y + p.height / 2 && b.x > p.x + p.width / 2 && b.y + b.height <= p.y + p.height);
  };
  expect(await inCorner()).toBe(true);
  // Where the search matched, and more about the document in one line.
  await expect(tile.locator('mark', { hasText: 'Quittengelee' })).toBeVisible();
  await expect(tile.getByTitle(/1 note/)).toBeVisible();
  // Turning the pages in the tile (built-in archive): the page is really rendered.
  await tile.hover();
  await tile.getByRole('button', { name: 'Next page' }).click();
  await expect(count).toHaveText('2/3');
  const second = tile.getByRole('img', { name: 'Page 2 of 3' });
  await expect.poll(() => second.evaluate((i) => (i as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(0);
  await tile.getByRole('button', { name: 'Previous page' }).click();
  await expect(count).toHaveText('3');

  // Medium tiles: no turning; details, preview and download over the thumbnail.
  await page.getByRole('button', { name: 'Medium tiles' }).click();
  await expect(tile.getByRole('button', { name: 'Next page' })).toHaveCount(0);
  await tile.hover();
  const download = tile.getByRole('link', { name: 'Download' });
  await expect(download).toBeVisible();
  await expect(download).toHaveAttribute('href', `/api/documents/${id}/file?original=true&inline=false`);
  // Still at the bottom right, but above the buttons, not on the download button.
  await expect.poll(inCorner).toBe(true);
  await expect
    .poll(async () => {
      const [b, d] = await Promise.all([count.boundingBox(), download.boundingBox()]);
      return Boolean(b && d && b.y + b.height <= d.y);
    })
    .toBe(true);
});

test('adds a note to a document', async ({ page }) => {
  await login(page);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: { name: 'notiz.pdf', mimeType: 'application/pdf', buffer: makePdf([['Rechnung mit Notiz']]) },
      skipAnalysis: 'true',
    },
  });
  const id = (await res.json()).results[0].documentId as number;
  await page.goto(`/documents/${id}`);
  await page.getByRole('tab', { name: 'Notes' }).click();
  await page.getByLabel('New note').fill('Bezahlt am 2. April');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Bezahlt am 2. April')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Notes (1)' })).toBeVisible();
});

test('connects an e-mail account with the sign-in at Microsoft', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=archive');
  const card = page.getByRole('region', { name: 'Microsoft' });
  await card.getByLabel('Application (client) ID').fill('e2e-client-id');
  await expect(page.getByLabel('E-mail redirect URI')).toHaveText(/\/api\/intake\/mail\/oauth\/callback$/);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await (await page.request.get('/api/intake/mail/oauth')).json()).microsoft).toBe(true);

  await page.goto('/libraries');
  // The provider's sign-in page (not reached in the test): answers that the user cancelled.
  const origin = new URL(page.url()).origin;
  let authorize: URL | null = null;
  await page.route('https://login.microsoftonline.com/**', async (route) => {
    authorize = new URL(route.request().url());
    await route.fulfill({
      status: 302,
      headers: {
        location: `${origin}/api/intake/mail/oauth/callback?error=access_denied&state=${authorize.searchParams.get('state')}`,
      },
    });
  });
  await page
    .getByRole('button', { name: /Familie/ })
    .first()
    .click();
  await page.getByRole('tab', { name: 'E-mail' }).click();
  await page.getByRole('button', { name: 'Add an e-mail account' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Outlook');
  await page.getByLabel('Sign-in').selectOption('microsoft');
  await expect(page.getByLabel('IMAP server')).toHaveValue('outlook.office365.com');
  await page.getByRole('button', { name: 'Sign in with Microsoft' }).click();

  // Back on the e-mail accounts of the library, with what happened.
  await expect(page.getByText('The sign-in was cancelled or denied')).toBeVisible();
  expect(authorize!.searchParams.get('client_id')).toBe('e2e-client-id');
  expect(authorize!.searchParams.get('code_challenge_method')).toBe('S256');
  await expect(page.getByRole('tab', { name: 'E-mail', selected: true })).toBeVisible();
  await expect(page.getByText(/Microsoft sign-in \(not connected\)/)).toBeVisible();
});

test('shares a document with a link that works without an account', async ({ page, browser }) => {
  await login(page);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: {
      file: { name: 'teilen.pdf', mimeType: 'application/pdf', buffer: makePdf([['Einladung zum Sommerfest']]) },
      skipAnalysis: 'true',
    },
  });
  const id = (await res.json()).results[0].documentId as number;
  await page.goto(`/documents/${id}`);
  await page.getByRole('button', { name: 'Share' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share' });
  await dialog.getByLabel('Valid for').selectOption('30');
  await dialog.getByRole('button', { name: 'Create link' }).click();
  const link = dialog.getByRole('list', { name: 'Share links' }).getByRole('textbox', { name: 'Link' });
  await expect(link).toHaveValue(/\/share\/[A-Za-z0-9_-]{43}$/);
  const url = await link.inputValue();

  // Someone without an account opens it.
  const stranger = await browser.newContext();
  const file = await stranger.request.get(url);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toBe('application/pdf');

  await dialog.getByRole('button', { name: 'Revoke link' }).click();
  await page.getByRole('dialog', { name: 'Revoke this link?' }).getByRole('button', { name: 'Revoke' }).click();
  await expect(dialog.getByText('Not shared')).toBeVisible();
  expect((await stranger.request.get(url)).status()).toBe(404);
  await stranger.close();
});

test('lists the shared documents in the menu under the inbox and revokes a link there', async ({ page }) => {
  await login(page);
  const api = appRequest(page);
  const upload = await api.post('/api/documents/upload', {
    multipart: {
      file: { name: 'flyer.pdf', mimeType: 'application/pdf', buffer: makePdf([['Flyer Tag der offenen Tür']]) },
      skipAnalysis: 'true',
      title: 'Flyer Tag der offenen Tür',
    },
  });
  const id = (await upload.json()).results[0].documentId as number;
  expect((await api.post(`/api/documents/${id}/share-links`, { data: { expiresInDays: 7 } })).status()).toBe(200);

  await page.goto('/');
  const menu = page.getByRole('navigation', { name: 'Main' });
  const entries = await menu.getByRole('link').allInnerTexts();
  // In the administration group (#1094): after the tags and libraries, before the settings.
  expect(entries.indexOf('Share links')).toBeGreaterThan(entries.indexOf('Tags & metadata'));
  expect(entries.indexOf('Share links')).toBeLessThan(entries.indexOf('Settings'));
  await menu.getByRole('link', { name: 'Share links' }).click();
  await expect(page).toHaveURL(/\/share-links$/);
  const list = page.getByRole('list', { name: 'Share links' });
  const row = list.getByRole('listitem').filter({ hasText: 'Flyer Tag der offenen Tür' });
  await expect(row.getByRole('textbox', { name: 'Link' })).toHaveValue(/\/share\/[A-Za-z0-9_-]{43}$/);

  await row.getByRole('button', { name: 'Revoke link' }).click();
  await page.getByRole('dialog', { name: 'Revoke this link?' }).getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByText('No share links')).toBeVisible();
  await page.getByLabel('Show').selectOption('ended');
  await expect(page.getByText('No share links')).toBeVisible();
});

test('splits a scanned stack at separator pages', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=archive');
  await page.getByRole('switch', { name: 'Split at separator pages' }).click();
  await expect(page.getByLabel('Text of the separator barcode')).toHaveValue('PATCHT');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect
    .poll(async () => (await (await page.request.get('/api/settings')).json()).config.archive.builtin.barcodes.split)
    .toBe(true);

  const stack = await makeBarcodePdf([
    { text: 'Erster Brief vom Amt' },
    { barcode: 'PATCHT' },
    { text: 'Zweiter Brief vom Amt' },
  ]);
  const res = await appRequest(page).post('/api/documents/upload', {
    multipart: { file: { name: 'stapel.pdf', mimeType: 'application/pdf', buffer: stack }, skipAnalysis: 'true' },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const [result] = (await res.json()).results;
  expect(result.documentIds).toHaveLength(2);
  await page.goto(`/documents/${result.documentIds[1]}`);
  await expect(page.getByRole('heading', { level: 1, name: 'stapel_2' })).toBeVisible();
});

test('makes a backup now and lists it under Settings → Backup', async ({ page }) => {
  await login(page);
  await page.goto('/settings?tab=backup');
  // No password set: the page says what that means.
  await expect(page.getByText(/^Without a password, anyone who has a backup file/)).toBeVisible();
  await page.getByRole('button', { name: 'Back up now' }).click();
  const files = page.getByRole('list', { name: 'Backup files' });
  await expect(files.getByText(/^paperless-ai-backup-\d{8}-\d{6}\.tar$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/: [1-9]\d* documents, /)).toBeVisible();
  const status = await (await page.request.get('/api/backup')).json();
  expect(status.lastSuccess).toMatchObject({ missing: 0, encrypted: false });
  expect(status.lastSuccess.files).toBeGreaterThan(0);
  // A file to keep elsewhere (#1115).
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    files.getByRole('link', { name: /^Download paperless-ai-backup-/ }).first().click(),
  ]);
  expect(download.suggestedFilename()).toBe(status.lastSuccess.file);
});

test('says which documents have damaged files, and why an older backup stays (#1180)', async ({ page }) => {
  await login(page);
  const status = await (await page.request.get('/api/backup')).json();
  const file = (name: string, keptFor: string[]) => ({ name, bytes: 1000, createdAt: '2026-12-20T03:00:00.000Z', encrypted: false, keptFor });
  await page.route('**/api/backup', (route) =>
    route.fulfill({
      json: {
        ...status,
        lastSuccess: { ...status.lastSuccess, damaged: 1, missing: 1, affected: [3, 7] },
        backups: [
          file('paperless-ai-backup-20261227-030000.tar', ['newest', 'daily']),
          file('paperless-ai-backup-20261220-030000.tar', ['intact']),
        ],
      },
    }),
  );
  await page.goto('/settings?tab=backup');
  await expect(page.getByText('2 file(s) of the archive are damaged or missing')).toBeVisible();
  await expect(page.getByRole('link', { name: '#7' })).toHaveAttribute('href', '/documents/7');
  await expect(page.getByRole('listitem').filter({ hasText: '20261220' })).toContainText('last without damaged files');
});

test('opens the guides of the installed version from the account menu and the command palette (#1182)', async ({ page }) => {
  await login(page);
  const { version } = await (await page.request.get('/api/session')).json();
  const guides = `https://github.com/clusterzx/paperless-ai/blob/v${version}/docs/guide/README.md`;
  await page.getByRole('button', { name: /Account & appearance/ }).click();
  await expect(page.getByRole('dialog', { name: 'Account and appearance' }).getByRole('link', { name: 'Help' })).toHaveAttribute('href', guides);
  await page.keyboard.press('Escape');
  await page.evaluate('window.open = (url) => { document.title = String(url); return null; }');
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('handbook');
  await page.getByRole('option', { name: 'Help' }).click();
  await expect.poll(() => page.title()).toBe(guides);
});

for (const { name, locale, texts } of [
  { name: 'German', locale: 'de-DE', texts: germanTexts },
  { name: 'French', locale: 'fr-FR', texts: frenchTexts },
]) {
  test(`speaks ${name} to a ${name} browser and switches the language in the account menu`, async ({ browser }) => {
    const own = (text: string) => texts[text] ?? text;
    const greeting = (greetings: string[]) =>
      new RegExp(`^(${greetings.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);
    const context = await browser.newContext({ locale });
    await context.addInitScript(() => localStorage.setItem('pai-support-snoozed-until', String(Date.now() + 86_400_000)));
    const page = await context.newPage();
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('lang', locale.slice(0, 2));
    const independent = own('Paperless-AI is an independent project, not affiliated with Paperless-ngx.');
    await expect(page.getByText(independent)).toBeVisible();
    const home = page.getByRole('heading', {
      level: 1,
      name: greeting(['Good night', 'Good morning', 'Good afternoon', 'Good evening'].map(own)),
    });
    // As login(): the sign-in rate limit can answer "retry in N seconds" after the other tests.
    for (let attempt = 0; attempt < 3 && page.url().endsWith('/login'); attempt++) {
      await page.fill('#username', USER);
      await page.fill('#password', PASSWORD);
      await page.getByRole('button', { name: own('Sign in'), exact: true }).click();
      const limited = page.getByRole('alert').filter({ hasText: /Rate limit exceeded/ });
      await expect(home.or(limited)).toBeVisible();
      if (await home.isVisible()) break;
      const seconds = Number(/retry in (\d+)/.exec((await limited.textContent()) ?? '')?.[1] ?? 30);
      await page.waitForTimeout((seconds + 1) * 1000);
    }
    await expect(home).toBeVisible();
    expect(own('Sign in')).not.toBe('Sign in');
    await expect(
      page
        .getByRole('navigation', { name: own('Main') })
        .getByRole('link', { name: new RegExp(own('Documents')) })
        .first(),
    ).toBeVisible();

    // The account menu switches to English – kept in this browser.
    await page.getByRole('button', { name: new RegExp(own('Account & appearance')) }).click();
    await expect(page.getByText(independent)).toBeVisible();
    await page.getByRole('radio', { name: 'English' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening|night)/ })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening|night)/ })).toBeVisible();
    await context.close();
  });
}

test('draws the pages of a PDF on a phone, whose browser shows none inside of a page', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL });
  await context.addInitScript(() => localStorage.setItem('pai-support-snoozed-until', String(Date.now() + 86_400_000)));
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await login(page);
  problems.length = 0;

  const pages = Array.from({ length: 12 }, (_, i) => [`Handbuch, Seite ${i + 1}`, 'Montage und Pflege']);
  const upload = await appRequest(page).post('/api/documents/upload?skipAnalysis=true', {
    multipart: { file: { name: 'handbuch.pdf', mimeType: 'application/pdf', buffer: makePdf(pages) }, skipAnalysis: 'true' },
  });
  const { results } = (await upload.json()) as { results: { documentId: number }[] };
  const id = results[0]!.documentId;
  await page.goto(`/documents/${id}`);

  const viewer = page.getByRole('region', { name: /handbuch/i });
  await expect(viewer).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  const first = viewer.getByRole('img', { name: 'Page 1', exact: true });
  await expect(first.locator('canvas')).toBeVisible();
  const inked = () =>
    first.locator('canvas').evaluate((el) => {
      const c = el as unknown as { width: number; height: number; getContext(type: '2d'): { getImageData(...area: number[]): { data: Uint8ClampedArray } } };
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      return data.some((v, i) => i % 4 === 0 && v < 100);
    });
  expect(await inked()).toBe(true);

  // Only the pages near the visible part take memory.
  const last = viewer.getByRole('img', { name: 'Page 12', exact: true });
  await expect(last.locator('canvas')).toHaveCount(0);
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator('canvas')).toBeVisible();
  await expect(first.locator('canvas')).toHaveCount(0);

  const width = (await last.boundingBox())!.width;
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await last.boundingBox())!.width).toBeGreaterThan(width * 1.4);
  // The page itself does not scroll sideways, only the viewer.
  expect(await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await expect(page.getByRole('link', { name: 'Open in a new tab' })).toHaveAttribute('href', `/api/documents/${id}/file`);
  expect(problems).toEqual([]);

  // A file the viewer cannot read: say so and offer the file.
  await page.route(`**/api/documents/${id}/file`, (route) =>
    route.fulfill({ contentType: 'application/pdf', body: 'not a PDF' }),
  );
  await page.reload();
  await expect(page.getByText('The PDF could not be displayed')).toBeVisible();
  await context.close();
});

test('uploads a stack, which waits in the inbox and is split with a suggestion', async ({ page }) => {
  await login(page);
  // Where the fake AI would split; the third page is blank.
  let asked = 0;
  let answer = () => {};
  const wait = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/split/suggest', async (route) => {
    asked++;
    await wait;
    return route.fulfill({
      json: {
        documents: [
          { from: 1, to: 1, title: 'Reifenrechnung', confidence: 0.9 },
          { from: 2, to: 3, title: 'Kontoauszug', confidence: 0.9 },
        ],
        pages: 3,
        blank: [3],
        ocr: false,
        model: 'mock-gpt',
      },
    });
  });
  await page.goto('/inbox');
  await page.getByRole('switch', { name: 'Stack without separator sheets' }).click();
  await expect(page.getByRole('switch', { name: 'Do not analyse with the AI' })).toBeDisabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'stapel.pdf',
    mimeType: 'application/pdf',
    buffer: makePdf([['Reifenhandel Rechnung 17'], ['Kontoauszug Musterbank 12'], ['']]),
  });
  await expect(page.getByText('Stacks to split')).toBeVisible();
  await page.getByRole('button', { name: 'Split', exact: true }).click();

  // Nothing is divided before the AI has answered.
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'The AI is looking for the documents…' })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Parts' })).toHaveValue('1-3');
  await expect(dialog.getByRole('textbox', { name: 'Parts' })).toBeDisabled();
  await expect(dialog.getByRole('region')).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'Split', exact: true })).toBeDisabled();
  answer();
  await expect(dialog.getByRole('heading', { name: 'Kontoauszug' })).toBeVisible();
  await expect(dialog.getByText('1 blank page(s) are marked as removed.')).toBeVisible();

  // Back from the large page, the list is where it was.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 420 });
  await dialog.getByRole('button', { name: 'Enlarge page 3' }).click();
  await expect(dialog.getByRole('img', { name: 'Page 3' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Back to the parts' }).click();
  await expect(dialog.getByRole('button', { name: 'Enlarge page 3' })).toBeInViewport({ ratio: 0.5 });
  await page.setViewportSize(size);

  // Two parts become one document, which keeps the title of the first.
  await expect(dialog.getByRole('button', { name: 'Join with the one before' })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Join with the one before' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Parts' })).toHaveValue('1-3');
  await expect(dialog.getByRole('heading', { name: 'Reifenrechnung' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Kontoauszug' })).toBeHidden();

  // A document is cut in two, in the list and from the large page; the rest gets no title.
  const parts = dialog.getByRole('textbox', { name: 'Parts' });
  await dialog.getByRole('button', { name: 'Split here: page 3 starts a new document' }).click();
  await expect(parts).toHaveValue('1-2, 3');
  await expect(dialog.getByRole('heading', { name: 'Document 2' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Enlarge page 2' }).click();
  await dialog.getByRole('button', { name: 'Split here', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Split here', exact: true })).toBeHidden();
  await dialog.getByRole('button', { name: 'Back to the parts' }).click();
  await expect(parts).toHaveValue('1, 2, 3');
  await dialog.getByRole('button', { name: 'Suggest with AI' }).click();
  await expect(parts).toHaveValue('1, 2-3');

  await dialog.getByRole('button', { name: 'Split all 2' }).click();
  await expect(dialog.getByRole('checkbox', { name: 'Analyse the new documents with AI' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByText('Drop documents here')).toBeVisible();
  await expect(page.getByText('Stacks to split')).toBeHidden();
  expect(asked).toBe(2);
});
