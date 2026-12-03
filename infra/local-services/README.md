# Email, file storage and virus scanning

Saqrih One talks to three standard services (ADR-020). Any product that speaks the same protocol works.

| Need | Protocol | Local, free | Production |
| --- | --- | --- | --- |
| Email | SMTP | Mailpit (keeps messages, sends nothing) | Any email provider with SMTP |
| Files | S3 | SeaweedFS | Any S3-compatible private bucket |
| Virus scanning | clamd | ClamAV | ClamAV |

## Settings
| Variable | Needed by | Notes |
| --- | --- | --- |
| `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION` | API and worker | https in production. Both refuse to start if strangers can read the bucket. The key needs only read, write and delete on this bucket |
| `SCANNER=clamav`, `CLAMAV_HOST`, `CLAMAV_PORT` | Worker | clamd has no login or encryption: same machine or private network only. Use the limits in `clamd.conf` |
| `EMAIL_DRIVER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `SMTP_USER`, `SMTP_PASSWORD` | Worker | `SMTP_SECURITY` is `starttls` (default), `tls`, or `none` (refused in production) |

In production the API checks the same settings at startup, so give it the drivers, hosts and `SMTP_FROM` too. Keep `SMTP_USER` and `SMTP_PASSWORD` with the worker only.

## Run locally
**With Docker** (written but not tested: the development machine has no Docker): `docker compose -f infra/local-services/docker-compose.yml up -d`, then create the bucket `saqrih-files` with any S3 tool.

**Without Docker** (tested): unpack Mailpit, SeaweedFS and ClamAV into `<folder>/mailpit`, `<folder>/seaweedfs` and `<folder>/clamav/<version>`, and run `freshclam` into ClamAV's `database` folder.

**Test:** from `apps/api`, `SERVICES_HOME=<folder> npx jest --runInBand services`. It starts all three, uses them and stops them. Without `SERVICES_HOME` the real-service tests are skipped.

ClamAV used about 1 GB of memory here (measured); allow 2 GB, because it briefly needs more while reloading its virus list, and its virus list must be updated daily (`freshclam`).
