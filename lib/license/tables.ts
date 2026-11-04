/**
 * The license tables on a database that holds nothing else (the license VPS,
 * deploy/license): made by scripts/license-server.ts at start when missing.
 * The app's own databases get them from drizzle/0002_licenses.sql instead —
 * keep the two the same (lib/db/schema.ts: licenses, licenseDevices).
 */
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';

export async function ensureLicenseTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "licenses" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "key_hash" text NOT NULL,
      "key_last4" text NOT NULL,
      "label" text NOT NULL,
      "note" text,
      "max_devices" integer DEFAULT 1 NOT NULL,
      "expires_at" timestamp with time zone,
      "revoked_at" timestamp with time zone,
      "created_by" uuid,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL,
      CONSTRAINT "licenses_key_hash_unique" UNIQUE("key_hash")
    );
    CREATE TABLE IF NOT EXISTS "license_devices" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "license_id" uuid NOT NULL REFERENCES "licenses"("id") ON DELETE cascade,
      "device_id" text NOT NULL,
      "device_name" text,
      "os" text,
      "app_version" text,
      "last_ip" text,
      "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
      "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
      "removed_at" timestamp with time zone
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "license_devices_license_device_idx" ON "license_devices" USING btree ("license_id","device_id");
  `);
}
