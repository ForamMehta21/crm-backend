# MongoDB → PostgreSQL migration (Prisma, local Postgres, AWS EC2 + RDS)

Branch: `postgres-migration` (master is untouched until go-live).

**Rules that protect the data**

1. MongoDB is only **read** by the migration scripts. It stays intact (read-only) for at least 30 days after go-live.
2. Original Mongo `_id`s are kept as the Postgres primary keys (24-char hex), so URLs, references and logged-in JWTs keep working. New rows get ObjectId-style ids from `gen_object_id()`.
3. Every original document is also stored as-is in the `mongo_archive` table (canonical Extended JSON).
4. Nothing goes live until `npm run data:verify` passes: every Mongo document and field must match the API output from Postgres.
5. The API returns exactly the same JSON as before (`_id`, populated refs), so the **frontend needs no changes**.

---

## Phase 1: Code (done on the branch)

- [x] `prisma/schema.prisma`: 18 tables (admins, leads, lead_comments, lead_property_categories, property_types, property_conditions, landmarks, builders, investors, notifications, notification_leads, follow_up_picks, job_runs, wa_templates, wa_campaigns, wa_message_logs, wa_opt_outs, mongo_archive)
- [x] `prisma/migrations/20261118000000_init`: SQL plus the `gen_object_id()` function
- [x] `config/db.js`: Prisma client (replaces mongoose)
- [x] `db/models.js`: the old Mongoose validation (required, enums, trim, lowercase, email format, casting, unknown fields dropped)
- [x] `db/serialize.js`: API output identical to Mongoose (`_id`, populated objects, nested `stats`/`filters`)
- [x] All controllers, `middleware/auth.js`, `middleware/errorHandler.js` (Mongo 11000 → Prisma P2002), `services/followUpService.js` (`$sample` → `ORDER BY random()`), `services/waCampaignService.js`
- [x] The notification 90-day TTL index is replaced by a nightly 03:00 IST cleanup cron
- [x] Legacy Mongoose models and one-time scripts moved to `scripts/legacy-mongo/` (kept, not used)
- [x] `scripts/pg/migrateMongoToPg.js` (`--dry-run` = audit), `scripts/pg/verifyMigration.js`
- [x] Audit run against Atlas: 394 documents, 0 problems; 5 leads had a hidden `city` value, which now has its own column

## Phase 2: Run fully on local Postgres

- [ ] Stop the running `npm run dev` (nodemon), then run `npx prisma generate`
- [ ] Create the local database (in psql as `postgres`):
  ```sql
  CREATE USER crm WITH PASSWORD 'crm' CREATEDB;
  CREATE DATABASE crm_dev OWNER crm;
  ```
- [ ] Add `DATABASE_URL=postgresql://crm:crm@localhost:5432/crm_dev` to `backend/.env` (keep `MONGODB_URI` for the copy)
- [ ] `npm run db:migrate` creates the tables
- [ ] `npm run data:migrate` copies Atlas into local Postgres (read-only on Atlas)
- [ ] `npm run data:verify` must print **VERIFIED**
- [ ] `npm run dev`, then click through: login, dashboard counts, lead list/search/sort/filter, lead view/edit/create, comments, configuration multi-select, import (validate and import) and export, landmarks / property types / conditions / builders / investors CRUD, users, notification bell, today's follow-ups, run-now, WhatsApp pages
- [ ] Compare dashboard numbers with production (same totals per status)

## Phase 3: AWS setup (region ap-south-1 Mumbai)

**Network**
- [ ] Use the default VPC (or a new one) with at least 2 private subnets for RDS
- [ ] Security group `crm-ec2-sg`: inbound 22 (your IP only), 80 and 443 (anywhere)
- [ ] Security group `crm-rds-sg`: inbound 5432 **only from `crm-ec2-sg`**

**RDS PostgreSQL**
- [ ] Engine PostgreSQL 16 or 17, `db.t4g.micro` (free tier) or `db.t4g.small`, 20 GB gp3, storage autoscaling on
- [ ] Public access **No**, subnet group = private subnets, SG `crm-rds-sg`
- [ ] Encryption on, automated backups **14 days**, **deletion protection on**, Performance Insights optional
- [ ] Initial database name `crm`; master password stored in SSM Parameter Store / Secrets Manager
- [ ] Create an app user with least privilege (optional): `CREATE USER crm_app ...; GRANT ...`

**EC2**
- [ ] Ubuntu 24.04, `t3.small` (2 GB), Elastic IP attached, SG `crm-ec2-sg`, IAM role with SSM read
- [ ] Install Node 24 LTS, git, nginx, certbot, PM2 (`npm i -g pm2`), Redis (`apt install redis-server`, bind 127.0.0.1), or use ElastiCache later
- [ ] `git clone` the backend, `npm ci`, create `.env` (production values; **same `JWT_SECRET` as today** so nobody is logged out)
- [ ] `DATABASE_URL=postgresql://...rds.amazonaws.com:5432/crm?sslmode=require&connection_limit=10`
- [ ] `npm run db:migrate`
- [ ] `pm2 start server.js --name crm-api && pm2 save && pm2 startup`
- [ ] Nginx reverse proxy `api.<your-domain>` → `localhost:5000`; `certbot --nginx` for HTTPS
- [ ] DNS: an A record for `api.<your-domain>` pointing to the Elastic IP
- [ ] CloudWatch agent or `pm2 logrotate` for logs; a CloudWatch alarm on CPU and RDS free storage

## Phase 4: Rehearsal on AWS (before the real switch)

- [ ] Run `npm run data:migrate` and `npm run data:verify` from EC2 into RDS, then call the API directly and spot-check
- [ ] Point a Vercel **preview** deployment at the AWS API and click through everything
- [ ] Note how long the migration took (to size the maintenance window)
- [ ] Empty RDS again for the real run (drop and recreate the `crm` database, then `npm run db:migrate`)

## Phase 5: Go-live (cutover) — about 30 minutes, low-traffic time

1. [ ] Announce a short maintenance window. Stop writes on the old Render backend (suspend the service).
2. [ ] Take a final Atlas backup: `mongodump --uri="$MONGODB_URI" --out=backup-YYYYMMDD`, copied to S3 (versioned) and a local disk
3. [ ] On EC2: `npm run data:migrate`, then `npm run data:verify`. **If it doesn't say VERIFIED, stop and turn Render back on. No data has changed anywhere.**
4. [ ] Take a manual RDS snapshot `crm-after-migration` (kept permanently)
5. [ ] `pm2 restart crm-api`
6. [ ] Vercel: set the frontend API URL env var to `https://api.<your-domain>`, then redeploy
7. [ ] Update `ALLOWED_ORIGINS` (the Vercel domain), `FRONTEND_URL`, `CRON_SECRET`
8. [ ] Meta WhatsApp dashboard: set the webhook URL to `https://api.<your-domain>/api/whatsapp/webhook`
9. [ ] Smoke test: login, lead counts match the verify report, add a comment, today's follow-ups, notifications
10. [ ] Merge `postgres-migration` into `master`/`main` (only after the steps above pass)

## Phase 6: Rollback (only if needed)

- Atlas was never modified. Turn the Render service back on and point Vercel back to it.
- Anything created after go-live exists only in Postgres. Export it with a by-id script before switching back.

## Phase 7: Cleanup (30+ days later)

- [ ] Final `mongodump` archived to S3 Glacier, then pause or delete the Atlas cluster
- [ ] `npm uninstall mongoose mongodb`, delete `scripts/legacy-mongo/` and `scripts/pg/` (or keep for history), remove `MONGODB_URI`
- [ ] Turn off the Render service

## Useful commands

| Command | What it does |
|---|---|
| `npm run db:migrate` | Create/upgrade tables (`prisma migrate deploy`) |
| `npm run db:migrate:dev` | Create a new migration after editing `schema.prisma` (local only) |
| `npm run db:studio` | Browse the data in a web UI |
| `npm run data:audit` | Read-only audit of MongoDB (no writes anywhere) |
| `npm run data:migrate` | Copy MongoDB → Postgres (re-runnable, never overwrites) |
| `npm run data:verify` | Field-by-field proof that nothing was lost |
| `npm run seed` | Create the default admin (empty databases only) |

Reports are written to `scripts/pg/reports/`. They're git-ignored because they contain customer data.
