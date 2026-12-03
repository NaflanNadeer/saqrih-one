# ADR-020: Email, file storage and virus scanning

Status: Accepted (M10.1). Completes the provider part of ADR-006. Hosting is not chosen.

## Decision
- **Standard protocols, not vendors:** SMTP, S3 and clamd, behind the existing `EmailProvider`, `BlobStore` and `MalwareScanner` interfaces. The document, sharing and download rules of ADR-006 did not change.
- **No presigned S3 links.** Browsers never reach the bucket. Files stay encrypted there, and downloads keep going through the API's 5-minute, per-user links.
- **SeaweedFS instead of MinIO for local testing:** MinIO's download server no longer offers its program (checked 2026-12-04).
- **Two new libraries, neither with dependencies of its own:** `nodemailer` (MIT-0) and `aws4fetch` (MIT). The AWS SDK was avoided for its size. The clamd protocol is about 40 lines, so it has no library.
- **Scanning fails closed.** Only an exact "OK" releases a file. If ClamAV is down the file stays locked and is retried for about 3 hours, then marked as failed.
- **Email is sent at least once.** The message's row is locked while sending, so two workers can't both send it. If the worker dies after the mail server accepts a message but before that is saved, it is sent again with the same Message-ID, which many mail systems drop as a duplicate. A refused address is not retried.
- **Production refuses to start** with development drivers, missing settings, unencrypted connections to storage or email, the published development key or passwords, no sign-in provider, or a publicly readable bucket.

## Consequences
- "Accepted" means the mail system took the message, not that it arrived. Bounce reports are not read.
- Password-protected PDFs can't be looked into by ClamAV and pass if nothing else is wrong.
- KMS-managed keys (ADR-006) are still to do.
