export function gestationalWeek(dueDate: string, today = new Date()): number {
  if (!dueDate) return 1;
  const due = new Date(`${dueDate}T12:00:00`);
  const start = new Date(due);
  start.setDate(start.getDate() - 280);
  const elapsedDays = Math.floor((today.getTime() - start.getTime()) / 86400000);
  return Math.max(1, Math.min(42, Math.floor(elapsedDays / 7) + 1));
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

function keyFor(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

type AppDataCheckup = import("../types").Checkup;
