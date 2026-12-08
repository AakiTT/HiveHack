CREATE TABLE IF NOT EXISTS `blackboard_relation` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`source_id` text NOT NULL,
	`target_id` text NOT NULL,
	`kind` text NOT NULL,
	`confidence` integer DEFAULT 100 NOT NULL,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_id`) REFERENCES `blackboard`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_id`) REFERENCES `blackboard`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `bb_relation_session_idx` ON `blackboard_relation` (`session_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `bb_relation_source_idx` ON `blackboard_relation` (`source_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `bb_relation_target_idx` ON `blackboard_relation` (`target_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `bb_relation_pair_idx` ON `blackboard_relation` (`source_id`,`target_id`);
