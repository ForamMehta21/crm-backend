-- ObjectId-style ids (24 hex chars: 4-byte unix time + 8 random bytes), so new rows look like
-- and sort like the ids migrated from MongoDB. Uses only built-ins (PostgreSQL 13+, works on RDS).
CREATE OR REPLACE FUNCTION gen_object_id() RETURNS VARCHAR(24) AS $$
  SELECT lpad(to_hex(floor(extract(epoch FROM clock_timestamp()))::bigint), 8, '0')
      || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16);
$$ LANGUAGE sql VOLATILE;


-- CreateTable
CREATE TABLE "admins" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'agent',
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_types" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_conditions" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_conditions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "landmarks" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "landmarks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leads" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "lead_type" TEXT,
    "full_name" TEXT,
    "phone_number" TEXT NOT NULL,
    "email" TEXT,
    "city" TEXT,
    "budget" DOUBLE PRECISION,
    "ref" TEXT,
    "property_type" TEXT,
    "property_condition_id" VARCHAR(24),
    "preferred_location" TEXT,
    "landmark_id" VARCHAR(24),
    "lead_status" TEXT DEFAULT 'New',
    "assigned_to_id" VARCHAR(24),
    "created_by_id" VARCHAR(24),
    "remarks" TEXT,
    "next_call_date" TIMESTAMPTZ(3),
    "purpose_of_buying" TEXT,
    "property_preference" TEXT,
    "age_of_property" TEXT,
    "timeline_to_buy" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_property_categories" (
    "lead_id" VARCHAR(24) NOT NULL,
    "property_type_id" VARCHAR(24) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "lead_property_categories_pkey" PRIMARY KEY ("lead_id","property_type_id")
);

-- CreateTable
CREATE TABLE "lead_comments" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "lead_id" VARCHAR(24) NOT NULL,
    "text" TEXT NOT NULL,
    "added_by_id" VARCHAR(24),
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "lead_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "builders" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "name" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "company_name" TEXT NOT NULL,
    "running_projects" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "upcoming_projects" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "completed_projects" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "builders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "investors" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "name" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "details" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "investors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "recipient_id" VARCHAR(24) NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL DEFAULT '',
    "date_key" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_leads" (
    "notification_id" VARCHAR(24) NOT NULL,
    "lead_id" VARCHAR(24) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "notification_leads_pkey" PRIMARY KEY ("notification_id","lead_id")
);

-- CreateTable
CREATE TABLE "follow_up_picks" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "lead_id" VARCHAR(24) NOT NULL,
    "date_key" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "done_at" TIMESTAMPTZ(3),
    "done_by_id" VARCHAR(24),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "follow_up_picks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_runs" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "job" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "summary" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_templates" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "meta_template_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "components" JSONB NOT NULL DEFAULT '[]',
    "variables" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "synced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wa_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_campaigns" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "name" TEXT NOT NULL,
    "template_id" VARCHAR(24),
    "variable_mapping" JSONB NOT NULL DEFAULT '{}',
    "filters" JSONB NOT NULL DEFAULT '{}',
    "filter_assigned_to_id" VARCHAR(24),
    "scheduled_at" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "stats_total" INTEGER NOT NULL DEFAULT 0,
    "stats_sent" INTEGER NOT NULL DEFAULT 0,
    "stats_delivered" INTEGER NOT NULL DEFAULT 0,
    "stats_read" INTEGER NOT NULL DEFAULT 0,
    "stats_failed" INTEGER NOT NULL DEFAULT 0,
    "stats_replied" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" VARCHAR(24),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wa_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_message_logs" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "campaign_id" VARCHAR(24) NOT NULL,
    "lead_id" VARCHAR(24),
    "phone" TEXT NOT NULL,
    "rendered_message" TEXT,
    "meta_message_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "failed_reason" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "replied_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wa_message_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_opt_outs" (
    "id" VARCHAR(24) NOT NULL DEFAULT gen_object_id(),
    "phone" TEXT NOT NULL,
    "lead_id" VARCHAR(24),
    "reason" TEXT NOT NULL DEFAULT 'User sent STOP',
    "opted_out_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wa_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mongo_archive" (
    "collection" TEXT NOT NULL,
    "mongo_id" TEXT NOT NULL,
    "doc" JSONB NOT NULL,
    "imported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mongo_archive_pkey" PRIMARY KEY ("collection","mongo_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admins_email_key" ON "admins"("email");

-- CreateIndex
CREATE UNIQUE INDEX "property_types_name_key" ON "property_types"("name");

-- CreateIndex
CREATE UNIQUE INDEX "property_conditions_name_key" ON "property_conditions"("name");

-- CreateIndex
CREATE UNIQUE INDEX "leads_phone_number_key" ON "leads"("phone_number");

-- CreateIndex
CREATE INDEX "leads_created_at_idx" ON "leads"("created_at");

-- CreateIndex
CREATE INDEX "leads_lead_status_idx" ON "leads"("lead_status");

-- CreateIndex
CREATE INDEX "leads_lead_type_idx" ON "leads"("lead_type");

-- CreateIndex
CREATE INDEX "leads_assigned_to_id_idx" ON "leads"("assigned_to_id");

-- CreateIndex
CREATE INDEX "leads_created_by_id_idx" ON "leads"("created_by_id");

-- CreateIndex
CREATE INDEX "leads_next_call_date_idx" ON "leads"("next_call_date");

-- CreateIndex
CREATE INDEX "leads_ref_idx" ON "leads"("ref");

-- CreateIndex
CREATE INDEX "lead_property_categories_property_type_id_idx" ON "lead_property_categories"("property_type_id");

-- CreateIndex
CREATE INDEX "lead_comments_lead_id_position_idx" ON "lead_comments"("lead_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");

-- CreateIndex
CREATE INDEX "notifications_recipient_id_created_at_idx" ON "notifications"("recipient_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_recipient_id_read_idx" ON "notifications"("recipient_id", "read");

-- CreateIndex
CREATE INDEX "notifications_created_at_idx" ON "notifications"("created_at");

-- CreateIndex
CREATE INDEX "notification_leads_lead_id_idx" ON "notification_leads"("lead_id");

-- CreateIndex
CREATE INDEX "follow_up_picks_date_key_idx" ON "follow_up_picks"("date_key");

-- CreateIndex
CREATE UNIQUE INDEX "follow_up_picks_lead_id_date_key_key" ON "follow_up_picks"("lead_id", "date_key");

-- CreateIndex
CREATE UNIQUE INDEX "job_runs_job_key_key" ON "job_runs"("job", "key");

-- CreateIndex
CREATE UNIQUE INDEX "wa_templates_meta_template_id_key" ON "wa_templates"("meta_template_id");

-- CreateIndex
CREATE INDEX "wa_campaigns_created_at_idx" ON "wa_campaigns"("created_at");

-- CreateIndex
CREATE INDEX "wa_message_logs_campaign_id_idx" ON "wa_message_logs"("campaign_id");

-- CreateIndex
CREATE INDEX "wa_message_logs_meta_message_id_idx" ON "wa_message_logs"("meta_message_id");

-- CreateIndex
CREATE INDEX "wa_message_logs_phone_created_at_idx" ON "wa_message_logs"("phone", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "wa_opt_outs_phone_key" ON "wa_opt_outs"("phone");

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_property_condition_id_fkey" FOREIGN KEY ("property_condition_id") REFERENCES "property_conditions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_landmark_id_fkey" FOREIGN KEY ("landmark_id") REFERENCES "landmarks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_property_categories" ADD CONSTRAINT "lead_property_categories_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_property_categories" ADD CONSTRAINT "lead_property_categories_property_type_id_fkey" FOREIGN KEY ("property_type_id") REFERENCES "property_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_comments" ADD CONSTRAINT "lead_comments_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_comments" ADD CONSTRAINT "lead_comments_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_leads" ADD CONSTRAINT "notification_leads_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_leads" ADD CONSTRAINT "notification_leads_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_up_picks" ADD CONSTRAINT "follow_up_picks_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_up_picks" ADD CONSTRAINT "follow_up_picks_done_by_id_fkey" FOREIGN KEY ("done_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_campaigns" ADD CONSTRAINT "wa_campaigns_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "wa_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_campaigns" ADD CONSTRAINT "wa_campaigns_filter_assigned_to_id_fkey" FOREIGN KEY ("filter_assigned_to_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_campaigns" ADD CONSTRAINT "wa_campaigns_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_message_logs" ADD CONSTRAINT "wa_message_logs_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "wa_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_message_logs" ADD CONSTRAINT "wa_message_logs_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_opt_outs" ADD CONSTRAINT "wa_opt_outs_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

