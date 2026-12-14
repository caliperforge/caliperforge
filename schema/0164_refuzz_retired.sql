UPDATE plans SET pipe_id = (SELECT id FROM pipes WHERE name = 'research')
  WHERE pipe_id IN (SELECT id FROM pipes WHERE name = 'refuzz');
DELETE FROM tick_lanes WHERE pipe IN (SELECT id FROM pipes WHERE name = 'refuzz');
DELETE FROM pipes WHERE name = 'refuzz';
