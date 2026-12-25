# Development

← [Documentation](README.md)

Requirements: Node.js ≥ 22.12.

```bash
npm install
npm run dev          # backend (tsx watch, port 3000) + web UI (Vite, port 5173)
npm run demo         # demo with a fake Paperless-ngx and a fake LLM: http://127.0.0.1:3456 (admin / demo1234)
npm run check        # typecheck + lint + unit/integration tests
npm run test:e2e     # Playwright end-to-end tests (uses the demo server)
npm run test:e2e:builtin   # end-to-end tests of the built-in archive
# compatibility check against a real (disposable!) Paperless-ngx instance:
PAPERLESS_URL=http://localhost:8000 PAPERLESS_TOKEN=… npx tsx e2e/real-paperless-check.ts
npm run build && npm start
```

- Architecture overview: [docs/ARCHITECTURE.md](../ARCHITECTURE.md)
- Design of the built-in archive: [docs/standalone](../standalone/README.md)

## Translations

The web interface is English, German and French. It follows the language of the browser; the account menu (bottom left → *Language*) switches it for this browser. Dates and numbers follow the language.

Texts are translated with `t()` from `src/web/lib/i18n.tsx` – the English text is the key, so the code stays readable and a missing translation shows the English text:

```tsx
<Button>{t('Save changes')}</Button>
toast.success(t('{n} document(s) stored', { n }));
tr('Connected as {name}', { name: <strong>{user}</strong> })   // with elements
```

The German texts are in `src/web/i18n/de/`, the French ones in `src/web/i18n/fr/` (one file per part of the interface; `common.ts` holds the glossary). `npx tsx scripts/i18n-check.ts [files…]` lists texts without a translation or with other placeholders; `test/web/i18n.test.ts` checks the whole interface (and that the dictionaries hold no unused texts). Pass literal texts to `t()` – the check finds them in the source. Messages from the server (errors, logs) stay English.

A new language: a folder next to `de/` with the same files, an entry in `LANGUAGES` and in `TRANSLATIONS` in `i18n.tsx`, and one in `scripts/i18n-check.ts` and `test/web/i18n.test.ts`.

## Contributing

Pull requests are welcome! Please run `npm run check` before submitting.
