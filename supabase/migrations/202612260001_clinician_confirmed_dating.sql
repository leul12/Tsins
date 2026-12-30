alter table public.pregnancies
  add column initial_due_date date,
  add column clinician_gestational_week integer,
  add column clinician_gestational_day integer,
  add column clinician_assessed_on date;

update public.pregnancies
set initial_due_date = due_date
where initial_due_date is null;

alter table public.pregnancies
  add constraint pregnancies_clinician_gestational_week_range
    check (clinician_gestational_week is null or clinician_gestational_week between 0 and 42),
  add constraint pregnancies_clinician_gestational_day_range
    check (clinician_gestational_day is null or clinician_gestational_day between 0 and 6),
  add constraint pregnancies_clinician_dating_complete
    check (
      (clinician_gestational_week is null and clinician_gestational_day is null and clinician_assessed_on is null)
      or
      (clinician_gestational_week is not null and clinician_gestational_day is not null and clinician_assessed_on is not null)
    );
