CREATE TABLE `aircraft` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ga_id` integer,
	`registration` text NOT NULL,
	`registration_raw` text NOT NULL,
	`callsign` text,
	`type` text,
	`class` text,
	`seats` integer,
	`class_source` text DEFAULT 'none' NOT NULL,
	`is_club` integer DEFAULT false NOT NULL,
	`is_visitor` integer DEFAULT false NOT NULL,
	`api_seats` integer,
	`api_configuration` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `aircraft_ga_id_unique` ON `aircraft` (`ga_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `aircraft_registration_unique` ON `aircraft` (`registration`);--> statement-breakpoint
CREATE TABLE `flight` (
	`uuid` text PRIMARY KEY NOT NULL,
	`gliding_app_id` integer,
	`date` text NOT NULL,
	`aircraft_id` integer,
	`match_tier` text NOT NULL,
	`registration_raw` text,
	`type_raw` text,
	`p1_pilot_id` integer,
	`p2_pilot_id` integer,
	`p1_name_raw` text,
	`p2_name_raw` text,
	`launch_method` text,
	`departure_site` text,
	`arrival_site` text,
	`is_home_departure` integer,
	`start_time` text,
	`land_time` text,
	`duration_min` real,
	`is_fis` integer,
	`api_is_training` integer,
	`is_private` integer,
	`is_training` integer,
	`training_confidence` text,
	`training_reason` text,
	`is_training_override` integer,
	`is_deleted` integer DEFAULT false NOT NULL,
	`igc_key` text,
	`igc_path` text,
	`igc_sha256` text,
	`igc_bytes` integer,
	`igc_status` text DEFAULT 'none' NOT NULL,
	`igc_error` text,
	`raw_json` text NOT NULL,
	`synced_at` text NOT NULL,
	FOREIGN KEY (`aircraft_id`) REFERENCES `aircraft`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`p1_pilot_id`) REFERENCES `pilot`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`p2_pilot_id`) REFERENCES `pilot`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `flight_date_idx` ON `flight` (`date`);--> statement-breakpoint
CREATE INDEX `flight_aircraft_idx` ON `flight` (`aircraft_id`);--> statement-breakpoint
CREATE INDEX `flight_p1_idx` ON `flight` (`p1_pilot_id`);--> statement-breakpoint
CREATE INDEX `flight_training_idx` ON `flight` (`is_training`);--> statement-breakpoint
CREATE INDEX `flight_launch_idx` ON `flight` (`launch_method`);--> statement-breakpoint
CREATE INDEX `flight_igc_status_idx` ON `flight` (`igc_status`);--> statement-breakpoint
CREATE TABLE `pilot` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ga_account_id` integer,
	`display_name` text NOT NULL,
	`normalised_name` text NOT NULL,
	`is_instructor` integer DEFAULT false NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pilot_ga_account_id_unique` ON `pilot` (`ga_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `pilot_normalised_name_unique` ON `pilot` (`normalised_name`);--> statement-breakpoint
CREATE TABLE `pilot_alias` (
	`pilot_id` integer NOT NULL,
	`alias` text NOT NULL,
	PRIMARY KEY(`pilot_id`, `alias`),
	FOREIGN KEY (`pilot_id`) REFERENCES `pilot`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pilot_alias_alias_unique` ON `pilot_alias` (`alias`);--> statement-breakpoint
CREATE TABLE `sync_run` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text DEFAULT 'running' NOT NULL,
	`years` text NOT NULL,
	`records_seen` integer DEFAULT 0 NOT NULL,
	`flights_upserted` integer DEFAULT 0 NOT NULL,
	`files_downloaded` integer DEFAULT 0 NOT NULL,
	`files_rejected` integer DEFAULT 0 NOT NULL,
	`traces_derived` integer DEFAULT 0 NOT NULL,
	`unmatched_with_trace` integer DEFAULT 0 NOT NULL,
	`errors_json` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `trace` (
	`flight_uuid` text PRIMARY KEY NOT NULL,
	`source_sha256` text NOT NULL,
	`fix_count` integer NOT NULL,
	`first_fix_utc` text,
	`last_fix_utc` text,
	`bbox_min_lat` real,
	`bbox_min_lon` real,
	`bbox_max_lat` real,
	`bbox_max_lon` real,
	`max_alt_amsl_m` real,
	`min_alt_amsl_m` real,
	`max_alt_agl_field_m` real,
	`ground_datum_m` real,
	`datum_method` text NOT NULL,
	`datum_channel` text,
	`on_field_fix_count` integer,
	`amsl_method` text NOT NULL,
	`geoid_sep_m` real,
	`implied_field_amsl_m` real,
	`logger_interval_median_s` real,
	`lod_fix_counts` text,
	`parse_status` text NOT NULL,
	`parse_warnings` text,
	`derived_at` text NOT NULL,
	FOREIGN KEY (`flight_uuid`) REFERENCES `flight`(`uuid`) ON UPDATE no action ON DELETE cascade
);
