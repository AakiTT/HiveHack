CREATE TABLE IF NOT EXISTS `proxy_replay` (
	`id` text PRIMARY KEY,
	`seq` integer NOT NULL,
	`name` text,
	`scheme` text NOT NULL,
	`method` text NOT NULL,
	`host` text NOT NULL,
	`port` integer NOT NULL,
	`path` text NOT NULL,
	`query` text,
	`raw_request` text NOT NULL,
	`status` integer,
	`duration_ms` integer,
	`response_headers` text,
	`response_body` text,
	`response_body_size` integer,
	`response_truncated` integer,
	`sensitive` text,
	`error` text,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `proxy_replay_seq_idx` ON `proxy_replay` (`seq`);
