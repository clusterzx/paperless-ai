# Installation

← [Documentation](README.md)

## Docker Compose

```yaml
# docker-compose.yml
services:
  paperless-ai:
    image: clusterzx/paperless-ai:latest
    container_name: paperless-ai
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - TZ=Europe/Berlin # your time zone: schedules, dates, logs
      # - TRUST_PROXY=1  # behind a reverse proxy (Traefik, Caddy, nginx, Coolify …)
    volumes:
      - paperless-ai_data:/app/data
      # Built-in archive: a folder for your scanner; set /scans as the watch folder in Settings → Archive & connection
      - ./scans:/scans
    extra_hosts:
      - "host.docker.internal:host-gateway" # to reach Ollama on the Docker host

volumes:
  paperless-ai_data:
```

```bash
docker compose up -d
```

Open `http://<your-server>:3000`. The setup wizard asks for your account, the archive (Paperless-ngx or the [built-in archive](built-in-archive.md)), the AI provider, the processing options and how the AI should write: who owns the archive, the language of titles and tags, and the kind of titles. From these answers it makes the system prompt; the prompt wizard (*Settings → Prompts & rules*) refines it later. With `SYSTEM_PROMPT` set, that step is skipped. No restart is needed afterwards.

> [!IMPORTANT]
> Until the first account exists, the setup wizard is open to everyone who can reach it. Complete the setup before the instance is reachable from other networks, and keep Paperless-AI in your local network or behind a VPN or an authenticating reverse proxy.

**Setup code:** when credentials are set before the first account exists – the Paperless-ngx token, an AI key, the OIDC client secret or the SMTP password as [environment variables](configuration.md), or a `data/.env` of 3.x – the wizard first asks for a setup code, so that nobody else can create the administrator who gets them. The code is in the log (`docker logs paperless-ai`) and in `data/setup-code`; it is no longer needed once the first account exists. The first account created by single sign-on needs it as well.

- **`/scans`** is only needed for the [built-in archive](built-in-archive.md) with a scanner or another program that drops files into a folder ([watch folders](intake.md#watch-folders)); with Paperless-ngx as the archive you can leave the line out. Any host folder works, e.g. `/srv/scans:/scans` or a NAS share.
- **`TZ`** sets the time zone of schedules, dates and logs (default: UTC).
- The `docker-compose.yml` of the repository builds the image from source, with the same folders (the host folder of `/scans` is `PAPERLESS_AI_SCANS_DIR`).

## Without the setup wizard

For an installation that has to come up without a browser (a reinstall, a test instance, a new host), the first administrator can come from environment variables:

```yaml
    environment:
      - PAPERLESS_AI_ADMIN_USERNAME=admin
      - PAPERLESS_AI_ADMIN_PASSWORD_FILE=/run/secrets/paperless_ai_admin_password # or PAPERLESS_AI_ADMIN_PASSWORD
    secrets:
      - paperless_ai_admin_password
```

The account is created at the start, only while there is no account yet; an existing account is never changed, and the variables are ignored from then on. The password follows the rules of the setup (at least 8 characters). A trailing line break in the file is not part of the password. With `PASSWORD_LOGIN=false` the first account comes from single sign-on, and the variables are not used.

**The setup is completed as well** when the archive (`PAPERLESS_AI_ARCHIVE`), the AI provider (`AI_PROVIDER` with its URL, key and model) and, with Paperless-ngx, its URL and token (`PAPERLESS_API_URL`, `PAPERLESS_API_TOKEN`) are environment variables too. Otherwise only the account is created: sign in with it and finish the wizard.

> [!WARNING]
> The wizard is where you test the connections and decide what the AI may analyse. Without it the defaults apply: **automatic processing of all documents**. With Paperless-ngx that means the AI starts on the whole archive at the first start. To limit it, set `DISABLE_AUTOMATIC_PROCESSING=yes`, or `PROCESS_PREDEFINED_DOCUMENTS=yes` with `TAGS` ([configuration](configuration.md)). The questions on how the AI should write are skipped too: the default prompt applies until you refine it in *Settings → Prompts & rules*.

Paperless-AI checks the connections to Paperless-ngx and to the AI once after such a start and writes a warning to the log when one fails (`docker logs paperless-ai`). With the [built-in archive](built-in-archive.md) the administrator owns the first library.

An instance with these variables has an account from its first start, so the setup cannot [restore a backup](backup.md#restoring): restore it with `cli.js restore`.

## Image variants

| Tag | For |
| --- | --- |
| `latest` (= `latest-cpu`), `4.x.y` | default – amd64 and arm64, OCR and local embeddings on the CPU |
| `latest-cuda`, `4.x.y-cuda` | NVIDIA GPU for OCR (amd64, CUDA 13 + cuDNN 9). Needs the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html), a driver ≥ 580 and a GPU with compute capability 7.5 or newer (see below); falls back to the CPU when no GPU is found |

```yaml
    image: clusterzx/paperless-ai:latest-cuda
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
```

> [!NOTE]
> The CUDA image runs OCR on GPUs with [compute capability](https://developer.nvidia.com/cuda-gpus) **7.5 or newer**: GeForce GTX 16xx, RTX 20xx and newer, Tesla T4, A- and H-series. Older GPUs (Pascal and Volta, e.g. GTX 10xx, Tesla P4, P40, P100 or V100) are not supported by CUDA 13 and the ONNX Runtime in the image: OCR then falls back to the CPU and the log shows `CUBLAS failure 8: the function requires an architectural feature absent from the device`. On such a machine use the `latest` image (PaddleOCR on the CPU) or a [vision model](ocr.md#vision-models-ollama-openai-compatible) served by Ollama, which still supports these GPUs.

## Paperless-ngx API user

With Paperless-ngx as the archive, create a dedicated user in Paperless-ngx with permission to *view* and *change* documents, tags, correspondents, document types and custom fields, and use its API token (*Profile → API Auth Token*). Only documents this user may change are processed.

## Instant processing with a Paperless-ngx workflow

Without it, new documents are picked up by the scheduled scan. To process them as soon as Paperless-ngx has consumed them:

1. Paperless-ngx → *Workflows* → *Add workflow*, trigger **Document Added**
2. Action **Webhook**: URL `http://paperless-ai:3000/api/webhook/document`, *Use parameters for webhook body*, parameter `url` = `{{ doc_url }}` (older Paperless-ngx versions write placeholders with single braces: `{doc_url}`; if the placeholder arrives unreplaced, Paperless-AI answers 400 and its log says so)
3. Header `x-api-key: <API key from Settings → API & webhooks>`

Optional parameters: `ocr` = `true` reads the document with OCR before the analysis (whatever *When should OCR run?* says); together with `analyze` = `false` only the OCR runs and the metadata stay as they are – for example in a second workflow, filtered to senders whose digital PDFs have an unreadable text layer. `ocr` answers 409 while OCR is turned off.

## Behind a reverse proxy

Set `TRUST_PROXY=1` (the number of proxy hops) so that client addresses (login rate limit) and secure cookies work. For [single sign-on](single-sign-on.md), the redirect URI is taken from the `X-Forwarded-Proto` / `X-Forwarded-Host` headers; set `PAPERLESS_AI_URL` if Paperless-AI sees another address than your browser.

Certificates of your own CA: see [Self-signed certificates](certificates.md).

## Next steps

- [Upgrading](upgrading.md) – from 3.x, and within 4.x
- [Configuration](configuration.md) – environment variables
- [Built-in archive](built-in-archive.md) – run without Paperless-ngx
