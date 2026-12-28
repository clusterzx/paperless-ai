/** The guides (docs/guide) of the installed version on GitHub; of a build without a release, the current ones. */
export function guideUrl(version: string | undefined): string {
  const ref = version && /^\d+\.\d+\.\d+$/.test(version) ? `v${version}` : 'main';
  return `https://github.com/clusterzx/paperless-ai/blob/${ref}/docs/guide/README.md`;
}
