CREATE TABLE IF NOT EXISTS `proxy_traffic` (
	`id` text PRIMARY KEY,
	`session_id` text,
	`scheme` text NOT NULL,
	`method` text NOT NULL,
	`host` text NOT NULL,
	`port` integer NOT NULL,
	`path` text NOT NULL,
	`query` text,
	`status` integer,
	`duration_ms` integer NOT NULL,
	`in_scope` integer NOT NULL,
	`ingested` integer NOT NULL,
	`request_headers` text NOT NULL,
	`request_body` text,
	`request_body_size` integer NOT NULL,
	`request_truncated` integer NOT NULL,
	`response_headers` text,
	`response_body` text,
	`response_body_size` integer NOT NULL,
	`response_truncated` integer NOT NULL,
	`error` text,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `proxy_traffic_created_idx` ON `proxy_traffic` (`time_created`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `proxy_traffic_host_idx` ON `proxy_traffic` (`host`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `proxy_traffic_session_idx` ON `proxy_traffic` (`session_id`);
