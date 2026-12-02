-- Multi-tenant support (see TENANTS-PLAN.md).
-- Every existing row is assigned to the first tenant, Goyam Consultancy. No row is changed otherwise
-- and nothing is deleted. Runs in one transaction (Prisma migrate), so it applies fully or not at all.

-- 1. Tenants table + Goyam Consultancy (fixed id, referenced by the data migration scripts)
CREATE TABLE "tenants" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "wa_access_token" TEXT,
    "wa_phone_number_id" TEXT,
    "wa_business_account_id" TEXT,
    "wa_webhook_verify_token" TEXT,
    "meta_api_version" TEXT,
    "gmail_user" TEXT,
    "gmail_app_password" TEXT,
    "notify_email" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tenants_name_key" ON "tenants"("name");
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");
CREATE UNIQUE INDEX "tenants_wa_phone_number_id_key" ON "tenants"("wa_phone_number_id");

INSERT INTO "tenants" ("id", "name", "slug")
VALUES ('000000000000000000000001', 'Goyam Consultancy', 'goyam-consultancy');

-- 2. tenant_id columns. Existing rows get Goyam through the temporary default, which is then removed
--    so new rows must always say which tenant they belong to.
ALTER TABLE "leads"        ADD COLUMN "tenant_id" VARCHAR(24) NOT NULL DEFAULT '000000000000000000000001';
ALTER TABLE "builders"     ADD COLUMN "tenant_id" VARCHAR(24) NOT NULL DEFAULT '000000000000000000000001';
ALTER TABLE "investors"    ADD COLUMN "tenant_id" VARCHAR(24) NOT NULL DEFAULT '000000000000000000000001';
ALTER TABLE "wa_templates" ADD COLUMN "tenant_id" VARCHAR(24) NOT NULL DEFAULT '000000000000000000000001';
ALTER TABLE "wa_campaigns" ADD COLUMN "tenant_id" VARCHAR(24) NOT NULL DEFAULT '000000000000000000000001';
ALTER TABLE "wa_opt_outs"  ADD COLUMN "tenant_id" VARCHAR(24) NOT NULL DEFAULT '000000000000000000000001';

ALTER TABLE "leads"        ALTER COLUMN "tenant_id" DROP DEFAULT;
ALTER TABLE "builders"     ALTER COLUMN "tenant_id" DROP DEFAULT;
ALTER TABLE "investors"    ALTER COLUMN "tenant_id" DROP DEFAULT;
ALTER TABLE "wa_templates" ALTER COLUMN "tenant_id" DROP DEFAULT;
ALTER TABLE "wa_campaigns" ALTER COLUMN "tenant_id" DROP DEFAULT;
ALTER TABLE "wa_opt_outs"  ALTER COLUMN "tenant_id" DROP DEFAULT;

-- Users: every existing user belongs to Goyam. Only a super admin may have no tenant.
ALTER TABLE "admins" ADD COLUMN "tenant_id" VARCHAR(24);
UPDATE "admins" SET "tenant_id" = '000000000000000000000001' WHERE "role" <> 'superadmin';
ALTER TABLE "admins" ADD CONSTRAINT "admins_tenant_required"
    CHECK ("role" = 'superadmin' OR "tenant_id" IS NOT NULL);

-- 3. Uniqueness is now per tenant (the same phone can be a lead of both businesses)
DROP INDEX "leads_phone_number_key";
DROP INDEX "wa_opt_outs_phone_key";
DROP INDEX "wa_templates_meta_template_id_key";

CREATE UNIQUE INDEX "leads_tenant_id_phone_number_key" ON "leads"("tenant_id", "phone_number");
CREATE UNIQUE INDEX "wa_opt_outs_tenant_id_phone_key" ON "wa_opt_outs"("tenant_id", "phone");
CREATE UNIQUE INDEX "wa_templates_tenant_id_meta_template_id_key" ON "wa_templates"("tenant_id", "meta_template_id");

CREATE INDEX "admins_tenant_id_idx" ON "admins"("tenant_id");
CREATE INDEX "builders_tenant_id_idx" ON "builders"("tenant_id");
CREATE INDEX "investors_tenant_id_idx" ON "investors"("tenant_id");
CREATE INDEX "wa_campaigns_tenant_id_idx" ON "wa_campaigns"("tenant_id");

-- 4. Foreign keys (a tenant that still has data cannot be deleted)
ALTER TABLE "admins" ADD CONSTRAINT "admins_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "builders" ADD CONSTRAINT "builders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "investors" ADD CONSTRAINT "investors_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wa_templates" ADD CONSTRAINT "wa_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wa_campaigns" ADD CONSTRAINT "wa_campaigns_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wa_opt_outs" ADD CONSTRAINT "wa_opt_outs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
