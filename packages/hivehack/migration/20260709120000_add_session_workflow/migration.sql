ALTER TABLE "session" ADD COLUMN "workflow_id" text;
ALTER TABLE "session" ADD COLUMN "workflow_step" integer DEFAULT 0 NOT NULL;
