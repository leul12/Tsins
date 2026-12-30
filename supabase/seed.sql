insert into public.guideline_items
  (guideline_set, week_start, week_end, visit_type, label, items_json, reminder_offset_days, cadence_days)
values
  ('ethiopia', 8, 12, 'booking', 'Booking visit', '["BP","Urinalysis","CBC","Blood type/Rh","HIV","Syphilis","Hepatitis B","Dating/NT ultrasound","Folic acid education"]'::jsonb, 3, null),
  ('ethiopia', 16, 16, 'routine', '16-week visit', '["BP","Urinalysis","Review screening results"]'::jsonb, 2, null),
  ('ethiopia', 18, 22, 'scan', 'Anomaly scan visit', '["Anomaly scan","BP","Urinalysis"]'::jsonb, 3, null),
  ('ethiopia', 24, 28, 'routine', '24–28-week visit', '["OGTT","BP","Urinalysis","Fundal height","CBC recheck","Anti-D if Rh-negative"]'::jsonb, 3, null),
  ('ethiopia', 28, 36, 'routine', 'Two-weekly visit', '["BP","Urinalysis","Fundal height","Fetal heart rate"]'::jsonb, 2, 14),
  ('ethiopia', 35, 37, 'screening', 'GBS screening', '["GBS screening"]'::jsonb, 3, null),
  ('ethiopia', 36, 40, 'routine', 'Weekly visit', '["BP","Urinalysis","Fundal height","Fetal heart rate","Fetal position"]'::jsonb, 2, 7),
  ('ethiopia', 41, 41, 'routine', '41-week visit', '["Prolonged pregnancy / induction discussion"]'::jsonb, 2, null)
on conflict (guideline_set, week_start, week_end, visit_type) do update
set label = excluded.label,
    items_json = excluded.items_json,
    reminder_offset_days = excluded.reminder_offset_days,
    cadence_days = excluded.cadence_days;
