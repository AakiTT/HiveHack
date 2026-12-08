CREATE TABLE "user_prompt_queue" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"label" text NOT NULL,
	"mode" text NOT NULL,
	"parts" text NOT NULL,
	"model" text,
	"agent" text,
	"variant" text,
	"system" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"error" text,
	"position" integer DEFAULT 0 NOT NULL,
	"time_created" integer NOT NULL,
	"time_updated" integer NOT NULL,
	FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE cascade ON UPDATE no action
);
CREATE INDEX "user_prompt_queue_session_status_position_idx" ON "user_prompt_queue" ("session_id","status","position");
