DELETE FROM settings WHERE key = 'board.weekly';
UPDATE pipes SET enabled = 0 WHERE name = 'refuzz';
