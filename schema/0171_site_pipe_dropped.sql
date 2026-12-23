INSERT OR IGNORE INTO pipes (name, enabled, window_start, window_end, max_concurrent)
  SELECT 'internal', 0, '07:00', '22:00', 1
  WHERE EXISTS (SELECT 1 FROM plans p JOIN pipes s ON s.id = p.pipe_id WHERE s.name = 'site');
UPDATE plans SET pipe_id = (SELECT id FROM pipes WHERE name = 'internal')
  WHERE pipe_id IN (SELECT id FROM pipes WHERE name = 'site');
DELETE FROM tick_lanes WHERE pipe IN (SELECT id FROM pipes WHERE name = 'site');
DELETE FROM pipes WHERE name = 'site';
DELETE FROM settings WHERE key = 'comms.site_dir';

-- legacy_alter_table keeps the rename from re-resolving the views that read `settings`.
PRAGMA legacy_alter_table = ON;

CREATE TABLE settings_next (
  key         TEXT PRIMARY KEY CHECK (key GLOB '[a-z][a-z0-9_.]*'),
  value       TEXT NOT NULL CHECK (key IN ('hq.path', 'comms.story_dir', 'science.dir', 'bench.report_only_checks', 'fuzzer.runs', 'paydesk.runs', 'bench.runs') OR (value <> '' AND value NOT GLOB '*[^-0-9a-z_.]*')),
  who         TEXT NOT NULL CHECK (who IN ('ceo', 'pr')),
  origin_kind TEXT NOT NULL CHECK (origin_kind IN ('rail', 'ruling', 'incident')),
  origin_ref  TEXT NOT NULL,
  set_at      TEXT NOT NULL CHECK (set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*')
);
INSERT INTO settings_next SELECT key, value, who, origin_kind, origin_ref, set_at FROM settings;
DROP TABLE settings;
ALTER TABLE settings_next RENAME TO settings;

PRAGMA legacy_alter_table = OFF;
