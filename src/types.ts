export type CheckupStatus = "scheduled" | "completed" | "missed";
export type LogType = "weight" | "bp" | "fundal_height" | "symptom" | "note" | "movement";
export type ScreenName = "onboarding" | "timeline" | "checkup" | "invite" | "logs" | "charts" | "triage" | "reminders" | "export" | "settings" | "account";

export interface CheckupItem {
  id: string;
  label: string;
  done: boolean;
  result: string;
}

export interface CheckupResults {
  bloodPressure: string;
  weight: string;
  fundalHeight: string;
  urinalysis: string;
  ultrasoundNotes: string;
}

export interface Checkup {
  id: string;
  scheduledAt: string;
  /** False or missing while the date is only the schedule's suggestion. */
  dateConfirmed?: boolean;
  label: string;
  location: string;
  clinician: string;
  notes: string;
  status: CheckupStatus;
  items: CheckupItem[];
  results: CheckupResults;
  attachmentUrls: string[];
  guidelineReminderDaysBefore: number;
  reminderDaysBefore?: number;
}

export interface LogEntry {
  id: string;
  type: LogType;
  value: string;
  secondaryValue?: string;
  loggedAt: string;
}

export interface Pregnancy {
  id: string;
  dueDate: string;
  initialDueDate?: string;
  clinicianDating?: {
    gestationalWeeks: number;
    gestationalDays: number;
    assessedOn: string;
  };
  lmpDate: string;
  guidelineSet: string;
  consented: boolean;
  ownerUserId?: string;
}

export interface ReminderPreference {
  checkups: boolean;
  milestones: boolean;
  customDays: number | null;
  /** Set once the user turns reminders on, so later changes reschedule them. */
  enabled?: boolean;
}

export interface AppData {
  pregnancy: Pregnancy | null;
  checkups: Checkup[];
  logs: LogEntry[];
  reminders: ReminderPreference;
  prePregnancyBmi: number;
  /** The account that last synced this device. */
  cloudUserId?: string;
  /** Stored on this device only. */
  clinicPhone?: string;
}

export const EMPTY_DATA: AppData = {
  pregnancy: null,
  checkups: [],
  logs: [],
  reminders: { checkups: true, milestones: true, customDays: null },
  prePregnancyBmi: 22,
};
