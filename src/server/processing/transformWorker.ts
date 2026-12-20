/**
 * Runs the transform of the external API (externalApi.ts) in a worker thread – inside QuickJS, a
 * JavaScript engine compiled to WebAssembly. Unlike node:vm this is a real sandbox: the code sees
 * only the plain JSON data it gets and the built-ins of the language (no Node.js, no files, no
 * network, no process), within a memory limit and a deadline.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSSyncVariant } from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-wasmfile-release-sync';

const MEMORY_LIMIT = 64 * 1024 * 1024;

interface Job {
  /**
   * Expressions that may evaluate to the function, tried in order: the first one that compiles and
   * is a function runs (the last one always).
   */
  fns: string[];
  json: string;
  timeoutMs: number;
  /** What runs (in messages): "Transform", "Code" … */
  label?: string;
}

type Result = { ok: true; json?: string } | { ok: false; error: string };

/** QuickJS stops the code at the deadline with "interrupted". */
const explained = (error: string, job: Job) =>
  /interrupted/i.test(error) ? `${job.label === undefined || job.label === 'Transform' ? 'The transform' : job.label} did not finish within ${job.timeoutMs / 1000} s` : error;

async function run(job: Job): Promise<Result> {
  const res = await evaluate(job);
  return res.ok ? res : { ok: false, error: explained(res.error, job) };
}

async function evaluate({ fns, json, timeoutMs }: Job): Promise<Result> {
  // A CommonJS package: depending on the module resolution its default export arrives wrapped (the engine unwraps it).
  const quickjs = await newQuickJSWASMModuleFromVariant(variant as unknown as QuickJSSyncVariant);
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT);
  runtime.setMaxStackSize(1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeoutMs));
  const vm = runtime.newContext();
  try {
    vm.newString(json).consume((h) => vm.setProp(vm.global, '__json', h));
    const read = (name: string) => vm.getProp(vm.global, name).consume((h) => vm.dump(h) as unknown);
    for (let i = 0; i < fns.length; i++) {
      const last = i === fns.length - 1;
      // The result leaves the sandbox as JSON text only. A candidate that is no function (code that
      // only looked like one) gives way to the next.
      const script = last
        ? `(async () => {
      const __fn = ${fns[i]}
      ;const __r = await __fn(JSON.parse(globalThis.__json));
      globalThis.__out = __r === undefined ? undefined : JSON.stringify(__r);
      globalThis.__done = true;
    })().catch((e) => { globalThis.__err = String((e && e.message) || e); globalThis.__done = true; });`
        : `(async () => {
      let __fn;
      // Defining a function never throws: an error here means the code is no function.
      try { __fn = ${fns[i]}
      ; } catch { __fn = undefined; }
      if (typeof __fn !== 'function') { globalThis.__next = true; globalThis.__done = true; return; }
      const __r = await __fn(JSON.parse(globalThis.__json));
      globalThis.__out = __r === undefined ? undefined : JSON.stringify(__r);
      globalThis.__done = true;
    })().catch((e) => { globalThis.__err = String((e && e.message) || e); globalThis.__done = true; });`;
      const evaluated = vm.evalCode(script, 'transform.js');
      if (evaluated.error) {
        const err = vm.dump(evaluated.error) as { message?: string; name?: string } | string;
        evaluated.error.dispose();
        // Not valid as this candidate (nothing ran): the next one.
        if (!last && typeof err === 'object' && err?.name === 'SyntaxError') continue;
        return { ok: false, error: typeof err === 'string' ? err : (err?.message ?? String(err)) };
      }
      evaluated.value.dispose();
      const jobs = runtime.executePendingJobs(-1);
      if (jobs.error) {
        const err = vm.dump(jobs.error) as { message?: string } | string;
        jobs.error.dispose();
        return { ok: false, error: typeof err === 'string' ? err : (err?.message ?? String(err)) };
      }
      if (read('__next') === true) {
        vm.setProp(vm.global, '__next', vm.undefined);
        vm.setProp(vm.global, '__done', vm.undefined);
        continue;
      }
      break;
    }
    if (read('__done') !== true) return { ok: false, error: 'it did not return a result' };
    const error = read('__err');
    if (typeof error === 'string') return { ok: false, error };
    const out = read('__out');
    return { ok: true, json: typeof out === 'string' ? out : undefined };
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

run(workerData as Job).then(
  (msg) => parentPort!.postMessage(msg),
  (err: unknown) => parentPort!.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) }),
);
