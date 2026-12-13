/**
 * An address a native app may wait at after single sign-on (#1117, appSignIn.ts): its own scheme
 * (`paperlessai://auth`), an https link it claims, or the loopback of a desktop app
 * (`http://127.0.0.1:…`, RFC 8252) - never a scheme a browser runs itself, never a fragment.
 * Without imports: the settings schema uses it, and the web app reads that schema's types.
 */
export function isAppRedirectUri(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || /[\s\\]/.test(value)) return false;
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ftp', 'ws', 'wss'].includes(scheme)) return false;
  if (scheme === 'http') return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return true;
}
