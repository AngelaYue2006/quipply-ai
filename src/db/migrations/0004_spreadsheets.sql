CREATE TABLE `spreadsheets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`format` text NOT NULL,
	`managed` integer DEFAULT false NOT NULL,
	`last_saved_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `spreadsheets_path_unique` ON `spreadsheets` (`path`);