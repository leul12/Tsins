export function gestationalWeek(dueDate: string, today = new Date()): number {
  if (!dueDate) return 1;
  const age = gestationalAgeFromDueDate(dueDate, today);
  return Math.max(1, Math.min(42, age.weeks + 1));
}

export function gestationalAgeFromDueDate(dueDate: string, onDate = new Date()): { weeks: number; days: number } {
  if (!isDateValue(dueDate)) throw new RangeError("Choose a valid estimated due date.");
  const [year, month, day] = dueDate.split("-").map(Number);
  const dueDay = Date.UTC(year, month - 1, day);
  const currentDay = Date.UTC(onDate.getFullYear(), onDate.getMonth(), onDate.getDate());
  const elapsedDays = Math.max(0, Math.min(300, Math.floor((currentDay - dueDay) / 86400000) + 280));
  return { weeks: Math.floor(elapsedDays / 7), days: elapsedDays % 7 };
}

export function dueDateFromGestationalAge(weeks: number, days: number, assessedOn: string): string {
  if (!Number.isInteger(weeks) || weeks < 0 || weeks > 42) {
    throw new RangeError("Gestational weeks must be between 0 and 42.");
  }
  if (!Number.isInteger(days) || days < 0 || days > 6) {
    throw new RangeError("Additional gestational days must be between 0 and 6.");
  }
  if (!isDateValue(assessedOn)) throw new RangeError("Choose a valid assessment date.");
  const [year, month, day] = assessedOn.split("-").map(Number);
  const due = new Date(Date.UTC(year, month - 1, day) + (280 - weeks * 7 - days) * 86400000);
  return due.toISOString().slice(0, 10);
}

export function visitDate(dueDate: string, week: number): string {
  const date = new Date(`${dueDate}T12:00:00`);
  date.setDate(date.getDate() - (41 - week) * 7);
  return date.toISOString();
}

export function dueDateFromLmp(lmpDate: string): string {
  const date = new Date(`${lmpDate}T12:00:00`);
  date.setDate(date.getDate() + 280);
  return date.toISOString().slice(0, 10);
}

export function buildSchedule(dueDate: string): AppDataCheckup[] {
  const templates = [
    { start: 10, end: 10, cadence: 1, reminderDays: 3, title: "Booking visit", items: ["BP", "Urinalysis", "CBC", "Blood type/Rh", "HIV", "Syphilis", "Hepatitis B", "Dating/NT ultrasound", "Folic acid education"] },
    { start: 16, end: 16, cadence: 1, reminderDays: 2, title: "16-week visit", items: ["BP", "Urinalysis", "Review screening results"] },
    { start: 20, end: 20, cadence: 1, reminderDays: 3, title: "Anomaly scan visit", items: ["Anomaly scan", "BP", "Urinalysis"] },
    { start: 26, end: 26, cadence: 1, reminderDays: 3, title: "24–28-week visit", items: ["OGTT", "BP", "Urinalysis", "Fundal height", "CBC recheck", "Anti-D if Rh-negative"] },
    { start: 28, end: 36, cadence: 2, reminderDays: 2, title: "Two-weekly visit", items: ["BP", "Urinalysis", "Fundal height", "Fetal heart rate"] },
    { start: 36, end: 40, cadence: 1, reminderDays: 2, title: "Weekly visit", items: ["BP", "Urinalysis", "Fundal height", "Fetal heart rate", "Fetal position"] },
    { start: 36, end: 36, cadence: 1, reminderDays: 3, title: "GBS screening", items: ["GBS screening"] },
    { start: 41, end: 41, cadence: 1, reminderDays: 2, title: "41-week visit", items: ["Prolonged pregnancy / induction discussion"] },
  ];
  const generated = new Map<number, AppDataCheckup>();
  templates.forEach((template) => {
    for (let week = template.start; week <= template.end; week += template.cadence) {
      const current = generated.get(week);
      if (current) {
        current.guidelineReminderDaysBefore = Math.min(current.guidelineReminderDaysBefore, template.reminderDays);
        template.items.forEach((label) => {
          if (!current.items.some((item) => item.id === keyFor(label))) {
            current.items.push({ id: keyFor(label), label, done: false, result: "" });
          }
        });
        if (!current.label.includes(template.title)) current.label = `${current.label} · ${template.title}`;
      } else {
        generated.set(week, {
          id: `week-${week}`,
          scheduledAt: visitDate(dueDate, week),
          label: template.title,
          location: "",
          clinician: "",
          notes: "",
          status: "scheduled",
          items: template.items.map((label) => ({ id: keyFor(label), label, done: false, result: "" })),
          results: { bloodPressure: "", weight: "", fundalHeight: "", urinalysis: "", ultrasoundNotes: "" },
          attachmentUrls: [],
          guidelineReminderDaysBefore: template.reminderDays,
        });
      }
    }
  });
  return Array.from(generated.values()).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
}

/** Two visits cannot share an exact time, so nudge a clash by a second. */
export function uniqueScheduledAt(scheduledAt: string, others: string[]): string {
  const taken = new Set(others.map((value) => new Date(value).getTime()));
  let time = new Date(scheduledAt).getTime();
  while (taken.has(time)) time += 1000;
  return new Date(time).toISOString();
}

/** Reminders arrive at 9:00, or two hours ahead for a same-day reminder. */
export function reminderTime(scheduledAt: string, daysBefore: number): Date {
  const date = new Date(scheduledAt);
  if (daysBefore <= 0) {
    date.setHours(date.getHours() - 2);
    return date;
  }
  date.setDate(date.getDate() - daysBefore);
  date.setHours(9, 0, 0, 0);
  return date;
}

function keyFor(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function isDateValue(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

type AppDataCheckup = import("../types").Checkup;
