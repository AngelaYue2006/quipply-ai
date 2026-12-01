CREATE TABLE `work_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`job_id` integer NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`priority` integer NOT NULL,
	`sort_key` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`detail` text,
	`run_id` integer,
	`started_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `work_items_state` ON `work_items` (`state`,`kind`);--> statement-breakpoint
CREATE INDEX `work_items_job` ON `work_items` (`job_id`);