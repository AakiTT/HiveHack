CREATE TABLE `blackboard` (
	`id` text PRIMARY KEY,
	`session_id` text NOT NULL,
	`source_session_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`time_created` integer,
	`time_updated` integer,
	CONSTRAINT `fk_blackboard_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `blackboard_session_idx` ON `blackboard` (`session_id`);
