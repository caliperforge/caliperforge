UPDATE pipes SET enabled = 0 WHERE name = 'comms';
DELETE FROM settings WHERE key = 'comms.story_dir';
CREATE TRIGGER plans_comms_retired BEFORE INSERT ON plans
WHEN NEW.template = 'comms'
BEGIN SELECT RAISE(ABORT, 'comms is retired: no new comms plan'); END;
