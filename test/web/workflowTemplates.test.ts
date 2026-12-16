/** The templates of the workflow gallery are valid workflows: what "Use this template" opens can be saved. */
import { describe, expect, it } from 'vitest';
import { workflowTemplates } from '../../src/web/lib/workflowTemplates.js';
import { workflowDefinitionSchema } from '../../src/server/workflows/schema.js';
import { graphProblems } from '../../src/shared/workflows.js';

describe('workflow templates', () => {
  it('are valid graphs the server accepts', () => {
    const templates = workflowTemplates((s) => s);
    expect(templates.length).toBeGreaterThanOrEqual(6);
    expect(new Set(templates.map((t) => t.id)).size).toBe(templates.length);
    for (const tpl of templates) {
      const def = tpl.build();
      expect(graphProblems(def.graph!), tpl.id).toEqual([]);
      const parsed = workflowDefinitionSchema.safeParse(def);
      expect(parsed.success, `${tpl.id}: ${parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 3))}`).toBe(true);
    }
  });
});
