-- Seeds server-wide message templates (#189). All 16 built-in templates from
-- 0119 address a single player ({player}), and the broadcast composer rightly
-- hides those because a broadcast has no addressee, so its template list was
-- empty. These six use no {player}; {server} stays valid (the composer fills it
-- in, the scheduler per target at send time).
--
-- Rollback-safe: data only, no schema change; the previous release lists
-- templates generically. ON CONFLICT DO NOTHING keeps an operator's edit of a
-- seeded row and re-running the migration harmless.
INSERT INTO message_templates (id, title, body, category, locale, sort_order, is_enabled, created_by)
VALUES
  ('0195b100-0000-7000-8000-000000000001', 'Rules reminder',
   'Reminder: no cheating, no teamkilling, respect your squad leaders. Have a good game on {server}!',
   'info', 'en', 110, true, NULL),
  ('0195b100-0000-7000-8000-000000000002', 'Напоминание о правилах',
   'Напоминание: без читов и тимкилов, уважайте сквадлидеров. Приятной игры на {server}!',
   'info', 'ru', 120, true, NULL),
  ('0195b100-0000-7000-8000-000000000003', 'Report cheaters',
   'Suspect a cheater on {server}? Report it to the admins in the Discord.',
   'info', 'en', 130, true, NULL),
  ('0195b100-0000-7000-8000-000000000004', 'Сообщите о читерах',
   'Подозреваете читера на {server}? Сообщите администраторам в Discord.',
   'info', 'ru', 140, true, NULL),
  ('0195b100-0000-7000-8000-000000000005', 'Restart soon',
   '{server} will restart soon. Finish the current match and rejoin in a few minutes.',
   'info', 'en', 150, true, NULL),
  ('0195b100-0000-7000-8000-000000000006', 'Скоро перезапуск',
   '{server} скоро перезапустится. Доиграйте матч и заходите снова через несколько минут.',
   'info', 'ru', 160, true, NULL)
ON CONFLICT (id) DO NOTHING;
