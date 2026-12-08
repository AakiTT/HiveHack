CREATE TABLE "judge_decision" (
	"id" text PRIMARY KEY NOT NULL,
	"tool" text NOT NULL,
	"args" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text NOT NULL,
	"outcome" text NOT NULL,
	"model" text NOT NULL,
	"provider_id" text NOT NULL,
	"session_id" text,
	"time_created" integer NOT NULL,
	"time_updated" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "judge_decision_time_created_idx" ON "judge_decision" ("time_created");
--> statement-breakpoint
CREATE INDEX "judge_decision_verdict_idx" ON "judge_decision" ("verdict");
--> statement-breakpoint
CREATE INDEX "judge_decision_tool_idx" ON "judge_decision" ("tool");
