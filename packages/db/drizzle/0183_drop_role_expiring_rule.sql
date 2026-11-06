-- T05.2: the VIP-expiry reminder is gone (T02), so the seeded `role_expiring` system alert
-- rule (0092) and its alert_events go too, and the type leaves alert_rules_type_chk. The
-- rows are deleted by type, not by the seeded id, so no row can block the narrowed CHECK.
DELETE FROM alert_events
WHERE rule_id IN (SELECT id FROM alert_rules WHERE type = 'role_expiring');
--> statement-breakpoint
DELETE FROM alert_rules WHERE type = 'role_expiring';
--> statement-breakpoint
ALTER TABLE "alert_rules" DROP CONSTRAINT IF EXISTS "alert_rules_type_chk";
--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_type_chk" CHECK ("alert_rules"."type" IN ('server_crashed','unusual_activity','admin_login_new_ip','custom'));
