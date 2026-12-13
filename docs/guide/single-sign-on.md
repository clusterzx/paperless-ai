# Single sign-on (OpenID Connect)

← [Documentation](README.md)

*Settings → Sign-in* connects Paperless-AI to your identity provider (or use the `OIDC_*` variables in [Configuration](configuration.md)). Register Paperless-AI there as a web application (*confidential* client, authorization code flow):

- **Redirect URI:** `https://paperless-ai.example.com/api/auth/oidc/callback` – shown in the settings, together with the **post-logout redirect URI** `https://paperless-ai.example.com/login`
- **Issuer URL:** the address in front of `/.well-known/openid-configuration` – *Test provider* checks it
- **Behind a reverse proxy** the address comes from the proxy's `X-Forwarded-Proto` / `X-Forwarded-Host` headers (Traefik, Caddy and most others send them). If the settings warn that Paperless-AI sees another address than your browser, set `PAPERLESS_AI_URL` (or *Public address* in the settings) to the address your browser uses

Who may sign in: everyone the provider lets through for this application, or – with *Allowed groups* – only members of these groups.

What they may do: accounts are *administrators* (settings, users, everything) or *members* (their libraries, with the role there). Accounts created by single sign-on start as members – the very first account of an installation as administrator. With `OIDC_ADMIN_GROUPS` the provider decides: members of these groups are administrators, everyone else members, checked at every sign-in (the last administrator is never demoted). The groups of the provider become groups of Paperless-AI (`OIDC_SYNC_GROUPS`, on by default), so a group can be member of a [library](built-in-archive.md#libraries-users-and-roles).

New accounts are created on the first sign-in; with *Create accounts automatically* off, an existing user signs in with the password once and links the account in *Settings → Account*. Once your account is linked you can switch off the password login – on a fresh installation (`PASSWORD_LOGIN=false`) the first single sign-on creates the first account.

| Provider | Notes |
| --- | --- |
| Authentik | *Applications → Providers → OAuth2/OpenID Provider*, redirect URI *strict*; issuer `https://authentik.example.com/application/o/<slug>/`. Groups come with the `profile` scope; bind the application to a group or policy to limit access. |
| Keycloak | Client with *Client authentication* on and *Standard flow*; issuer `https://keycloak.example.com/realms/<realm>`. For groups add a *Group Membership* mapper (claim `groups`, *Full group path* off) to the client's dedicated scope. |
| Authelia | Client with `redirect_uris`, `require_pkce: true`, `pkce_challenge_method: S256`, `token_endpoint_auth_method: client_secret_basic` and the scopes `openid profile email groups`; set *Scopes* (`OIDC_SCOPES`) to `openid profile email groups`. Issuer `https://auth.example.com`. |
| Others | Zitadel, Pocket ID, Kanidm, Entra ID, Google … work the same way. Without a client secret the client is treated as a public client (PKCE only). |

Signing in with single sign-on skips the two-factor code of Paperless-AI – use the multi-factor authentication of your provider. Provider down and the password login switched off? Start with `PASSWORD_LOGIN=true` and sign in with an account that has a password.

## Apps

Native apps for Paperless-AI can sign in with single sign-on too, without a password and without copying an API key by hand. An administrator allows the app first: *Settings → Sign-in → Apps that may sign in with single sign-on* (`OIDC_APP_REDIRECT_URIS`) takes the address the app returns to, as the app's documentation names it, e.g. `paperlessai://auth`. Nothing changes at the provider: the sign-in goes through the redirect URI of Paperless-AI as for the browser.

1. The app opens the sign-in of your provider in the system browser.
2. After the provider, Paperless-AI asks in the browser whether the app (with its device name) may sign in as you. Only confirm a sign-in you just started in the app yourself.
3. The browser goes back to the app with a one-time code (never the key itself), and the app exchanges it for a personal API key named after the device (*App: Pixel 9*). It shows under *Settings → API keys*; revoke it there to sign the device out.

Only the addresses in the list take part: the sign-in goes to whatever app waits at the address, so add only apps you trust. The code is valid once, for two minutes, and only together with a secret the app made for this sign-in (PKCE). It also works with the password login switched off. The browser gets no session of Paperless-AI from it. Accepted are an app's own scheme (`myapp://…` or, as RFC 8252 suggests, `io.example.myapp:/oauth/callback`), an `https://` link the app claims, and `http://127.0.0.1:<port>` or `http://localhost:<port>` for desktop apps. A scheme takes letters, digits, `+`, `-` and `.`, but no `_` (RFC 3986): browsers do not hand such an address to the app, so an Android package name like `io.example.my_app` needs another spelling.

For app developers: `GET /api/auth/oidc/login?app=1&redirect_uri=<address>&code_challenge=<S256 challenge>&code_challenge_method=S256&state=<random>&device_name=<name>`, then `POST /api/auth/token` with `{ "code", "codeVerifier" }` (or `code_verifier`), see [API](api.md). Errors come back to the address as `error`, `error_description` and `state`, as in OAuth. `GET /api/session` says under `login.appSso` whether an instance offers it.
