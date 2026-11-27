# Runbook: encrypted backup and restore drill

Plan threat T14 (backup exposure or a failed restore) calls for encrypted backups, kept separately from the database, with a restore drill every quarter. `scripts/backup-drill.mjs` is the drill. CI runs it on every merge through `apps/api/test/pilot-hardening.spec.ts`.

## What the drill does
1. `pg_dump -Fc` of `DB_NAME`, run as the owner role.
2. The dump is encrypted with AES-256-GCM under `BACKUP_KEY` before it touches disk. It is written to `BACKUP_DIR` with mode 0600, along with a SHA-256 sidecar file.
3. The file is decrypted and restored into a scratch database, `<db>_restore_<timestamp>`.
4. Verification:
   - the row count of every table equals the source;
   - `schema_migrations` is identical;
   - `audit_verify_chain()` returns NULL on the restored copy.
5. The scratch database is dropped. One JSON report is printed. The exit code is non-zero if anything fails.

A tampered file, or one encrypted with another key, fails decryption and is never restored (`error: decrypt_failed`).

## Run it
```bash
set -a; . ./.env; set +a        # BACKUP_KEY, DATABASE_ADMIN_URL
PG_BIN=/path/to/postgres/bin node scripts/backup-drill.mjs           # back up + restore + verify
PG_BIN=/path/to/postgres/bin node scripts/backup-drill.mjs --restore <file>   # verify an existing backup
```

## Results so far (local, synthetic data)
| Date | Database | Tables | Rows | Dump | Restore + verify | Result |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-11-28 | saqrih_dev | 27 | 715 | 0.4 s | 2.8 s | ok, audit chain intact |
| 2026-11-28 | saqrih_test | 25 | 778 | 0.6 s | 3.1 s | ok |

## Not covered yet (needs the hosting decision, D3)
- Scheduled backups and point-in-time recovery: use the managed Postgres service's PITR, plus this logical backup as an independent copy.
- Storage in a separate account or region, with the backup key held in the secret store, separate from `DOCUMENT_MASTER_KEY`.
- Agreed RPO and RTO targets. Proposed: RPO 15 minutes (PITR) and RTO 4 hours, to be confirmed with the owner.
- **Attachment blobs are not in the database dump.** Object-storage versioning or replication covers them once S3 is in place. Restoring only the database leaves the attachment rows without their blobs.
