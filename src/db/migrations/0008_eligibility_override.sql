ALTER TABLE `jobs` ADD `eligibility_override` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `eligibility_override_at` integer;--> statement-breakpoint
ALTER TABLE `jobs` ADD `eligibility_override_rules` text DEFAULT '[]' NOT NULL;