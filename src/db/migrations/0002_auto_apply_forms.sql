CREATE TABLE `application_forms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`job_id` integer NOT NULL,
	`ats` text NOT NULL,
	`fields` text NOT NULL,
	`hash` text NOT NULL,
	`fetched_at` integer NOT NULL,
	`error` text,
	`error_code` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `application_forms_job_id_unique` ON `application_forms` (`job_id`);--> statement-breakpoint
CREATE TABLE `application_plans` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`job_id` integer NOT NULL,
	`inputs_key` text NOT NULL,
	`status` text NOT NULL,
	`fields` text NOT NULL,
	`computed_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `application_plans_job_id_unique` ON `application_plans` (`job_id`);--> statement-breakpoint
CREATE TABLE `apply_answers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`question_id` integer NOT NULL,
	`value` text NOT NULL,
	FOREIGN KEY (`question_id`) REFERENCES `apply_questions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apply_answers_question_id_unique` ON `apply_answers` (`question_id`);--> statement-breakpoint
CREATE TABLE `apply_questions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`normalized_label` text NOT NULL,
	`label` text NOT NULL,
	`field_type` text NOT NULL,
	`options` text NOT NULL,
	`sensitive` integer DEFAULT false NOT NULL,
	`attestation` integer DEFAULT false NOT NULL,
	`seen_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apply_questions_normalized_label_unique` ON `apply_questions` (`normalized_label`);