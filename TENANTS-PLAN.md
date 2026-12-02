# Multi-tenant plan: Goyam Consultancy + second business, with a super admin

**Status (2026-11-25): implemented.** Local database migrated, isolation test passing (31 checks), runs in CI.

## Decisions (agreed)

| Topic | Decision |
|---|---|
| Existing data | All of it (372 leads, builders, investors, users, campaigns, templates) goes to **Goyam Consultancy** |
| Super admin | New role `superadmin`. Creates businesses (tenants), creates their admins, sees **all** data |
| Shared lists | Property types, property conditions and landmarks stay **shared** by both businesses |
| WhatsApp + email | **Separate per business** (own WhatsApp number/token, own Gmail sender and notify email) |
| Isolation | Shared database with a `tenant_id` column, enforced centrally in the data layer |

## Who sees what

| Role | Belongs to | Sees | Can create |
|---|---|---|---|
| `superadmin` | no business | Everything in all businesses, or one business picked in the header switcher | Businesses, their admins; records once a business is picked |
| `admin` | one business | Everything in **their** business | Leads, builders, investors, users (admin/agent) of their business |
| `agent` | one business | Leads they created or are assigned to (unchanged), builders/investors of their business | Leads in their business |

Nobody but the super admin can see the other business's data.

## Database (one new Prisma migration, no data removed)

New table `tenants`:
`id, name (unique), slug (unique), is_active, wa_access_token (encrypted), wa_phone_number_id (unique), wa_business_account_id, wa_webhook_verify_token, meta_api_version, gmail_user, gmail_app_password (encrypted), notify_email, created_at, updated_at`.

The migration inserts **Goyam Consultancy** with a fixed id `000000000000000000000001`.

`tenant_id` added (filled with Goyam's id for every existing row, then made required):

| Table | tenant_id | Unique rules change |
|---|---|---|
| admins | nullable (only the super admin has none; enforced by a CHECK) | email stays globally unique (it is the login) |
| leads | required | phone number unique **per business** (was global) |
| builders, investors | required | none |
| wa_templates | required | Meta template id unique per business |
| wa_campaigns | required | none |
| wa_opt_outs | required | phone unique per business |

Not changed (scoped through their parent): lead comments and categories (lead), follow-up picks (lead), message logs (campaign), notifications (personal, by recipient), job runs (key now includes the business).

Secrets in `tenants` (WhatsApp token, Gmail app password) are encrypted with AES-256-GCM using `TENANT_SECRET_KEY` (goes in AWS Secrets Manager `crm/prod/app`). The API never returns them, only "is set: yes/no".

## Enforcement (backend)

1. Login token unchanged. `protect` loads the user and sets the **tenant context** (AsyncLocalStorage):
   - admin/agent → their tenant; a user of an inactive business is refused.
   - superadmin → the business in the `X-Tenant-Id` header, or *all* when absent.
2. The Prisma client is extended once (`config/db.js`): for tenant tables every read, update, delete and count gets `tenant_id = <context>` added, and every create gets `tenant_id` filled in. Comments, picks and message logs are filtered through their parent. Controllers cannot forget it.
3. Super admin in *all businesses* mode can read and edit, but creating a record returns **400 "Select a business first"**.
4. Cross-tenant references are refused: a lead can only be assigned to a user of the same business.
5. Background work runs per business: daily digest, call reminders and WhatsApp campaigns each run inside that business's context, with its own WhatsApp and Gmail settings.
6. WhatsApp webhook: one URL for both; the business is found from `metadata.phone_number_id` in Meta's payload.
7. Goyam keeps working with today's `.env`/Secrets Manager WhatsApp and Gmail values until its settings are filled in on the Businesses page (fallback applies to Goyam only).

New API (super admin only):

| Method | Path | Purpose |
|---|---|---|
| GET | /api/tenants | List businesses with user/lead counts |
| POST | /api/tenants | Create business |
| GET/PUT | /api/tenants/:id | View / edit (name, active, WhatsApp, email settings) |
| POST | /api/tenants/:id/admins | Create an admin for that business |

## Frontend

- Role helpers: `admin` checks also accept `superadmin`.
- **Business switcher** in the top bar (super admin only): "All businesses" or one business; sent as `X-Tenant-Id`.
- **Businesses page** (`/tenants`): list, create, edit settings (secrets write-only), add admin.
- Business name shown in the sidebar profile; "Business" column in Leads, Builders, Investors and Users when the super admin views all businesses.
- Banner in *all businesses* mode: "Pick a business to add new records".

## Data migration and checks

- Local DB (already migrated): the new Prisma migration backfills Goyam, nothing else to do.
- AWS RDS: `db:migrate` creates the tables and Goyam, `data:migrate` copies Mongo with `tenant_id = Goyam`, `data:verify` also checks every row belongs to Goyam.
- `npm run seed:superadmin -- <email> <password> [name]` creates the super admin.
- CI: migration-vs-schema check, smoke test extended with a tenant isolation test (second business cannot see Goyam's leads, super admin can see both).

## How to use it

1. Create the super admin: `npm run seed:superadmin -- <email> <password> [name]`
2. Log in as the super admin → **Settings → Businesses** → *Add business* → fill WhatsApp/Gmail settings.
3. Use the person icon on the business row to create its first admin. That admin logs in and adds agents.
4. The switcher in the top bar (super admin only) shows *All businesses* or one; pick one before adding records.

## Steps

1. Schema + migration SQL (backfill) → apply locally → row counts unchanged.
2. Tenant context, Prisma extension, crypto helper, tenant config (WhatsApp/Gmail per business).
3. Auth/roles, tenants controller + routes, users controller.
4. Leads, import/export, builders, investors, notifications, follow-ups, WhatsApp (send, sync, webhook, queue).
5. Mongo migration + verify scripts, seed scripts.
6. Frontend: switcher, Businesses page, role checks, business columns.
7. Tests: isolation smoke test, CI, local end-to-end; update DEPLOY-AWS.md (`TENANT_SECRET_KEY`).

Rollback: everything is additive. Before go-live the old Render/Mongo production is untouched.
