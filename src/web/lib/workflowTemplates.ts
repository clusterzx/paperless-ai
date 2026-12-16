/**
 * Templates of workflows (the gallery on the workflows page): ready graphs to start from. Names of
 * tags, fields and addresses are examples that are adjusted after choosing one.
 */
import type { Action, GraphEdge, GraphNode, Trigger, WorkflowDefinition } from '../../shared/workflows.js';

/** The translation (t() of lib/i18n.tsx; given by the caller, so that tests need no React). */
type Translate = (text: string) => string;

export interface WorkflowTemplate {
  id: string;
  title: string;
  description: string;
  /** What it shows off (chips on the card). */
  features: string[];
  build: () => WorkflowDefinition;
}

const at = (col: number, row = 0) => ({ x: col * 260, y: row * 150 });
const action = (id: string, name: string, a: Action, col: number, row = 0): GraphNode => ({
  id,
  kind: 'action',
  name,
  action: a,
  position: at(col, row),
});
const edge = (from: string, to: string, port = 'next'): GraphEdge => ({ from, port, to });

function definition(t: Translate, name: string, trig: Trigger, nodes: GraphNode[], edges: GraphEdge[]): WorkflowDefinition {
  const trigger: GraphNode = { id: 'trigger', kind: 'trigger', name: t('Trigger'), position: at(0) };
  return {
    name,
    enabled: true,
    libraryId: null,
    trigger: trig,
    conditions: { op: 'all', items: [] },
    actions: [],
    stopAfterMatch: false,
    allowedLibraries: [],
    graph: { nodes: [trigger, ...nodes], edges },
  };
}

const tags = (names: string[]): Action => ({ type: 'add_tags', names });

export function workflowTemplates(t: Translate): WorkflowTemplate[] {
  return [
    {
      id: 'ocr-check',
      title: t('Check documents whose OCR did not help'),
      description: t('After OCR: tag documents whose text was kept or whose OCR failed, so you can look at them.'),
      features: [t('OCR finished'), t('Branch by value')],
      build: () =>
        definition(
          t,
          t('Check documents whose OCR did not help'),
          { type: 'ocr.finished', outcomes: ['kept', 'failed'] },
          [
            {
              id: 'outcome',
              kind: 'switch',
              name: t('Outcome'),
              value: '{{trigger.outcome}}',
              cases: [
                { id: 'kept', op: 'equals', value: 'kept' },
                { id: 'failed', op: 'equals', value: 'failed' },
              ],
              position: at(1),
            },
            action('tags1', t('Text kept'), tags([t('OCR: text kept')]), 2, -0.5),
            action('tags2', t('OCR failed'), tags([t('OCR: failed')]), 2, 0.5),
          ],
          [edge('trigger', 'outcome'), edge('outcome', 'tags1', 'case:kept'), edge('outcome', 'tags2', 'case:failed')],
        ),
    },
    {
      id: 'analysis-failed',
      title: t('Report analyses that gave up'),
      description: t('When the AI analysis of a document failed for the last time: tag it and send a notification.'),
      features: [t('The AI analysis failed')],
      build: () =>
        definition(
          t,
          t('Report analyses that gave up'),
          { type: 'analysis.failed', finalOnly: true },
          [
            action('tags1', t('Tag'), tags([t('Analysis failed')]), 1),
            action(
              'notify1',
              t('Notify'),
              { type: 'notify_inapp', users: [], groups: [], title: t('Analysis failed: {title}'), body: '{{trigger.reason}}' },
              2,
            ),
          ],
          [edge('trigger', 'tags1'), edge('tags1', 'notify1')],
        ),
    },
    {
      id: 'invoice-amount',
      title: t('Read the amount of invoices'),
      description: t(
        'After the AI analysis: for invoices, the AI reads the total into a custom field and the document is tagged.',
      ),
      features: [t('If / else'), t('Ask the AI for a value')],
      build: () =>
        definition(
          t,
          t('Read the amount of invoices'),
          { type: 'document.processed' },
          [
            {
              id: 'if1',
              kind: 'condition',
              name: t('Invoice?'),
              conditions: {
                op: 'any',
                items: [
                  { type: 'text', contains: 'Rechnung' },
                  { type: 'text', contains: 'Invoice' },
                ],
              },
              position: at(1),
            },
            action(
              'ai1',
              t('Amount'),
              { type: 'ai_extract', question: t('What is the total amount to pay?'), field: t('Amount') },
              2,
            ),
            action('tags1', t('Tag'), tags([t('Invoice')]), 3),
          ],
          [edge('trigger', 'if1'), edge('if1', 'ai1', 'true'), edge('ai1', 'tags1')],
        ),
    },
    {
      id: 'due-reminder',
      title: t('Remind of due dates'),
      description: t('The AI reads the due date; the workflow waits until that day and then sends a notification.'),
      features: [t('Ask the AI for a value'), t('Wait')],
      build: () =>
        definition(
          t,
          t('Remind of due dates'),
          { type: 'document.processed' },
          [
            action(
              'ai1',
              t('Due date'),
              { type: 'ai_extract', question: t('By which date must it be paid or answered?'), field: t('Due date') },
              1,
            ),
            {
              id: 'wait1',
              kind: 'wait',
              name: t('Wait for the day'),
              mode: 'until',
              minutes: 60,
              until: `{{nodes.ai1.answer}}`,
              position: at(2),
            },
            action(
              'notify1',
              t('Remind'),
              { type: 'notify_inapp', users: [], groups: [], title: t('Due today: {title}'), body: '{{document.url}}' },
              3,
            ),
          ],
          [edge('trigger', 'ai1'), edge('ai1', 'wait1'), edge('wait1', 'notify1')],
        ),
    },
    {
      id: 'erp-lookup',
      title: t('Look up the customer number in another system'),
      description: t(
        'Asks an API (with a stored credential) for the correspondent and writes the customer number into a custom field; a failure tags the document.',
      ),
      features: [t('Send an HTTP request'), t('Error path')],
      build: () =>
        definition(
          t,
          t('Look up the customer number in another system'),
          { type: 'document.processed' },
          [
            action(
              'http1',
              t('Ask the ERP'),
              {
                type: 'http_request',
                method: 'GET',
                url: 'https://erp.example.com/api/customers',
                query: [{ name: 'name', value: '{{document.correspondent}}' }],
                headers: [],
                bodyType: 'none',
                body: '',
                timeoutSeconds: 15,
                failOnError: true,
                responseFormat: 'json',
                sensitive: false,
                credentialId: null,
              },
              1,
            ),
            {
              id: 'if1',
              kind: 'condition',
              name: t('Found?'),
              conditions: { op: 'all', items: [{ type: 'value', left: '{{nodes.http1.body}}', op: 'not_empty' }] },
              position: at(2),
            },
            action(
              'field1',
              t('Customer number'),
              { type: 'set_custom_field', name: t('Customer number'), value: '{{nodes.http1.body[0].id}}' },
              3,
            ),
            action('tags1', t('Not reachable'), tags([t('ERP not reachable')]), 2, 1.2),
          ],
          [edge('trigger', 'http1'), edge('http1', 'if1'), edge('if1', 'field1', 'true'), edge('http1', 'tags1', 'error')],
        ),
    },
    {
      id: 'webhook-tags',
      title: t('Tag documents from another system'),
      description: t('Another system calls the address of the workflow with documentId and a list of tags; each tag is added.'),
      features: [t('An incoming webhook'), t('For each element')],
      build: () =>
        definition(
          t,
          t('Tag documents from another system'),
          { type: 'webhook.incoming', token: '' },
          [
            { id: 'each1', kind: 'loop', name: t('Each tag'), items: '{{trigger.body.tags}}', max: 50, position: at(1) },
            action('tags1', t('Add the tag'), tags(['{{loop.item}}']), 2),
          ],
          [edge('trigger', 'each1'), edge('each1', 'tags1', 'each')],
        ),
    },
    {
      id: 'iban',
      title: t('Find the IBAN in the text'),
      description: t('A few lines of code find an IBAN in the text of new documents and write it into a custom field.'),
      features: [t('Run code (JavaScript)'), t('A value of the run')],
      build: () =>
        definition(
          t,
          t('Find the IBAN in the text'),
          { type: 'document.added', channels: [] },
          [
            action(
              'code1',
              t('Find the IBAN'),
              {
                type: 'run_code',
                code: "const m = document.content.replace(/\\s+/g, '').match(/[A-Z]{2}\\d{2}[A-Z0-9]{11,30}/);\nreturn { iban: m ? m[0] : null };",
                timeoutSeconds: 5,
              },
              1,
            ),
            {
              id: 'if1',
              kind: 'condition',
              name: t('Found?'),
              conditions: { op: 'all', items: [{ type: 'value', left: '{{nodes.code1.iban}}', op: 'not_empty' }] },
              position: at(2),
            },
            action('field1', 'IBAN', { type: 'set_custom_field', name: 'IBAN', value: '{{nodes.code1.iban}}' }, 3),
          ],
          [edge('trigger', 'code1'), edge('code1', 'if1'), edge('if1', 'field1', 'true')],
        ),
    },
  ];
}
