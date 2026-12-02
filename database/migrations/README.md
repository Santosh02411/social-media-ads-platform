# Database migrations

Cloudflare D1 applies the files in this folder in name order and remembers which ones it has run
(`wrangler d1 migrations apply ads-saas-db [--local]`).

Rules:

1. **Never edit a migration that has been applied anywhere.** Add a new, higher-numbered file instead.
   That is why `ALTER TABLE ... ADD COLUMN` without `IF NOT EXISTS` is safe here: each file runs exactly once.
2. **One concern per file**, named `NNNN_what_it_does.sql`.
3. **Make additive changes** (new tables, new nullable or defaulted columns) so the previous version of the app
   keeps working while a deploy rolls out. SQLite cannot drop or retype a column in place; do that with a
   copy-table migration and say so in the file's header comment.
4. Test it from scratch: `rm -rf backend/.wrangler && npm run db:local` (the integration script does this for every run).

| File | What it does |
| --- | --- |
| `0001_initial_schema.sql` | users, platforms, campaigns, media, jobs, logs |
| `0002_add_name_to_users.sql` | `users.name` |
| `0003_security_hardening.sql` | case-insensitive unique email |
| `0004_real_integrations.sql` | creative/targeting columns, `external_ref`, `metrics_daily` |
