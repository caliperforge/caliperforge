CREATE TABLE disk_spells (started TEXT PRIMARY KEY, ended TEXT);

INSERT INTO settings (key, value, who, origin_kind, origin_ref, set_at) VALUES ('host.min_free_disk_gb', '30', 'ceo', 'ruling', 'issue-2589', '2026-12-21');
