CREATE TABLE `apply_context_answers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`context_key` text NOT NULL,
	`label` text NOT NULL,
	`option` text,
	`reason` text NOT NULL,
	`not_a_fit` integer DEFAULT false NOT NULL,
	`model` text NOT NULL,
	`prompt_version` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apply_context_answers_context_key_unique` ON `apply_context_answers` (`context_key`);--> statement-breakpoint
CREATE TABLE `apply_dismissals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`group_key` text NOT NULL,
	`job_id` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apply_dismissals_key_job` ON `apply_dismissals` (`group_key`,`job_id`);--> statement-breakpoint
CREATE TABLE `apply_mappings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`mapping_key` text NOT NULL,
	`label` text NOT NULL,
	`mapping` text NOT NULL,
	`catalog_version` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apply_mappings_mapping_key_unique` ON `apply_mappings` (`mapping_key`);