import { describe, expect, it } from 'vitest';
import { runTransform } from '../../src/server/processing/externalApi.js';

describe('runTransform', () => {
  const data = { items: [{ name: 'ACME' }, { name: 'Globex' }] };

  it('accepts function bodies, functions and arrow functions', async () => {
    expect(await runTransform('return data.items.map((i) => i.name)', data)).toEqual(['ACME', 'Globex']);
    expect(await runTransform('function transform(d) { return d.items.length }', data)).toBe(2);
    expect(await runTransform('(d) => d.items[0]', data)).toEqual({ name: 'ACME' });
    expect(await runTransform('async (d) => { await null; return d.items[1].name }', data)).toBe('Globex');
    expect(await runTransform('', data)).toBe(data);
    expect(await runTransform('return undefined', data)).toBeUndefined();
  });

  it('runs a body that starts with a helper function, and a function with a semicolon after it', async () => {
    expect(await runTransform('function names(d) { return d.items.map((i) => i.name) }\nreturn names(data).join(", ")', data)).toBe('ACME, Globex');
    expect(await runTransform('(d) => d.items.length;', data)).toBe(2);
    expect(await runTransform('d => d.items[1];  ;\n', data)).toEqual({ name: 'Globex' });
    // An expression that is no function is a body (without return: nothing).
    expect(await runTransform('data.items.length', data)).toBeUndefined();
    // A real syntax error is reported as it is.
    await expect(runTransform('return (', data)).rejects.toThrow(/Transform failed/);
  });

  it('stops endless transforms – synchronous and asynchronous – without blocking the server', async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    try {
      await expect(runTransform('while (true) {}', data, 500)).rejects.toThrow(/did not finish|timed out/);
      await expect(runTransform('async function (d) { await null; for (;;) {} }', data, 500)).rejects.toThrow(/did not finish/);
    } finally {
      clearInterval(timer);
    }
    // the event loop of the server kept running meanwhile
    expect(ticks).toBeGreaterThan(20);
  });

  it('reports errors and has no access to the environment of the app', async () => {
    process.env.PAI_TEST_SECRET = 'secret';
    try {
      await expect(runTransform('throw new Error("boom")', data)).rejects.toThrow('Transform failed: boom');
      // The way out of node:vm (constructor of an outside object → Function → process) leads nowhere in QuickJS.
      await expect(runTransform('return data.constructor.constructor("return process.env.PAI_TEST_SECRET")()', data)).rejects.toThrow(/process/);
      await expect(runTransform("return data.constructor.constructor('return process')().getBuiltinModule('child_process').execSync('id').toString()", data)).rejects.toThrow(/process/);
      expect(await runTransform('return [typeof process, typeof require, typeof fetch, typeof globalThis.Buffer]', data)).toEqual(['undefined', 'undefined', 'undefined', 'undefined']);
      await expect(runTransform('return new Promise(() => {})', data)).rejects.toThrow(/did not return a result/);
    } finally {
      delete process.env.PAI_TEST_SECRET;
    }
  });
});

describe('runTransform limits', () => {
  it('stops transforms that take too much memory and handles large responses', async () => {
    await expect(runTransform('const a = []; for (;;) a.push("x".repeat(1000)); ', {}, 5000)).rejects.toThrow(/memory|did not finish/);
    const big = { items: Array.from({ length: 20_000 }, (_, i) => ({ name: `Kunde ${i}`, id: i })) };
    expect(await runTransform('return data.items.filter((i) => i.id % 1000 === 0).map((i) => i.name)', big)).toHaveLength(20);
    expect(await runTransform('return data.length', 'plain text answer')).toBe(17);
  });
});
