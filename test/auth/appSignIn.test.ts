/**
 * Single sign-on for apps (#1117): which addresses an app may wait at, and the one-time code that
 * only the app with the verifier of its challenge can exchange, once and within minutes.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { appRedirect, AppSignIns, isAppRedirectUri } from '../../src/server/appSignIn.js';

const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const challenge = createHash('sha256').update(verifier).digest('base64url');
const app = { redirectUri: 'paperlessai://auth', challenge, state: 'xyz', deviceName: 'Pixel 9' };

describe('single sign-on for apps', () => {
  it('takes app schemes, https links and the loopback of desktop apps as addresses', () => {
    for (const ok of ['paperlessai://auth', 'com.example.app:/oauth', 'https://app.example.com/callback', 'http://127.0.0.1:53682/cb', 'http://localhost:8080/', 'http://[::1]:9000/'])
      expect(isAppRedirectUri(ok), ok).toBe(true);
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'http://evil.example.com/cb',
      'https://app.example.com/cb#frag',
      'not a url',
      'paperlessai://auth\\..',
      '',
    ])
      expect(isAppRedirectUri(bad), bad).toBe(false);
  });

  it('adds the answer to the address the app waits at', () => {
    expect(appRedirect('paperlessai://auth', { code: 'c', state: 'a b' })).toBe('paperlessai://auth?code=c&state=a+b');
    expect(appRedirect('http://127.0.0.1:53682/cb?x=1', { error: 'access_denied' })).toBe('http://127.0.0.1:53682/cb?x=1&error=access_denied');
  });

  it('gives a code only after the confirmation, and exchanges it once with the right verifier', () => {
    let now = 1_000_000;
    const s = new AppSignIns(() => now);
    const id = s.awaitConsent(7, app);
    expect(s.consent(id)).toMatchObject({ userId: 7, app });
    expect(s.consent('other')).toBeNull();

    const { code } = s.decide(id, true)!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.decide(id, true)).toBeNull(); // used up
    expect(s.redeem(code!, verifier)).toMatchObject({ userId: 7, app: { deviceName: 'Pixel 9' } });
    expect(s.redeem(code!, verifier)).toBeNull(); // once

    // A wrong verifier uses the code up as well: no guessing.
    const second = s.decide(s.awaitConsent(7, app), true)!.code!;
    expect(s.redeem(second, `${verifier.slice(0, -1)}A`)).toBeNull();
    expect(s.redeem(second, verifier)).toBeNull();

    // Cancelled: no code.
    expect(s.decide(s.awaitConsent(7, app), false)).toMatchObject({ code: null });

    // Too late to confirm (5 minutes) or to exchange (2 minutes).
    const late = s.awaitConsent(7, app);
    now += 5 * 60_000;
    expect(s.consent(late)).toBeNull();
    const slow = s.decide(s.awaitConsent(7, app), true)!.code!;
    now += 2 * 60_000;
    expect(s.redeem(slow, verifier)).toBeNull();
  });
});
