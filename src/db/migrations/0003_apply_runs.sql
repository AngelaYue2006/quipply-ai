CREATE TABLE `apply_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`job_id` integer NOT NULL,
	`state` text NOT NULL,
	`active` integer,
	`plan_inputs_key` text NOT NULL,
	`steps` text NOT NULL,
	`fields` text NOT NULL,
	`captcha` text,
	`screenshot_path` text,
	`cancel_requested` integer DEFAULT false NOT NULL,
	`error` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apply_runs_one_active_per_job` ON `apply_runs` (`job_id`,`active`);--> statement-breakpoint
CREATE INDEX `apply_runs_job` ON `apply_runs` (`job_id`);