# ADR-006: Documents, files and application-level encryption

Status: Accepted for M3 (development providers only). **Production storage, scanning and email are in ADR-020 (M10.1). Key management still depends on the hosting decision (D3).**

## Context
Passport and QID numbers and document images are C4 data, and the worst realistic failure is one tenant reading another's identity documents (threats T1, T3). The plan requires:
- application-level encryption with per-tenant keys;
- private storage;
- links of 5 minutes or less, bound to the requesting user;
- a malware scan before release;
- no document data in logs.

## Decision
- **Document numbers.**
  - Encrypted with AES-256-GCM before they reach the database, under a key derived per organisation (HKDF-SHA256 over the master key, salted with the org id). The document id is the associated data.
  - A per-tenant HMAC blind index detects duplicates without decrypting. Formatting is ignored ("P-778 899" equals "p778899").
  - Only the last four characters are stored in clear, for masked display.
  - Revealing the full number needs its own permission (`document.number.read`) and is audited every time.
- **Attachments.**
  - Only PDF, JPEG and PNG up to 10 MB are accepted. The type is decided from the content (magic bytes), never from the header.
  - Files are encrypted with the tenant's attachment key before storage. The storage key `org/<org>/att/<id>` is the associated data, so a blob moved or copied elsewhere does not decrypt.
  - New files are quarantined (`pending`). An `attachment.scan` job runs the scanner.
  - Infected files are marked as such and their blob is deleted. Nothing but `clean` is ever served.
  - On download the SHA-256 is re-verified.
- **Download links.**
  - `POST …/download-link` returns `/files/<payload>.<hmac>`, valid for 5 minutes.
  - The link names the attachment, org and user. It works only with that same user's bearer token.
  - Membership, MFA and `document.file.read` are re-checked live on download, so suspending a member stops a link already issued.
  - Every failure except expiry is a 404. The file is served with a fixed safe file name, and both issue and download are audited.
- **Providers are interfaces** (`BlobStore`, `MalwareScanner`, `EmailProvider`). M3 ships development implementations only, and config refuses each one in production:
  - `LocalBlobStore`: a private local directory (`STORAGE_DIR`).
  - `DevEicarScanner`: detects only the EICAR test file. It exists so quarantine and release can be tested end to end.
  - `CaptureEmailProvider`: records messages and sends nothing.

## Consequences
- A database dump alone reveals no numbers or files. A storage dump alone reveals no files. Both together still need the master key.
- **Key management is the next step.** Today one master key comes from the environment. In production it moves to a KMS-wrapped data key per tenant, so a key can be rotated and a tenant crypto-shredded. The ciphertext version byte allows that migration.
- **Before production:**
  - an S3-compatible private bucket in the chosen region;
  - ClamAV (or a managed scanner) in place of `DevEicarScanner`;
  - a transactional email provider with delivery webhooks;
  - re-encoded image previews (T5) and optional watermarking, which are not built.
- Searching by full document number is not supported. Only exact-duplicate detection is, through the blind index.
