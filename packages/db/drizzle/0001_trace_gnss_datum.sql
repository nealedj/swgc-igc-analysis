ALTER TABLE `trace` ADD `gnss_datum` text;--> statement-breakpoint
ALTER TABLE `trace` ADD `gnss_datum_basis` text;--> statement-breakpoint
ALTER TABLE `trace` ADD `derive_version` integer DEFAULT 0 NOT NULL;