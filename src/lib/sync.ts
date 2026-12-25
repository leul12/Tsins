import NetInfo from "@react-native-community/netinfo";
import { AppData, CheckupResults, CheckupStatus, LogType } from "../types";
import { enqueueWrite, QueuedWrite, readQueue, replaceQueue, withQueueLock } from "./cache";
import { supabase } from "./supabase";

interface CheckupItemRow {
  item_key: string;
  label: string;
  done: boolean;
  result_text: string | null;
}

interface AttachmentRow {
  file_url: string;
}

interface CheckupRow {
  id: string;
  scheduled_at: string;
  label: string;
  location: string | null;
  clinician: string | null;
  notes: string | null;
  results_json: Partial<CheckupResults> | null;
  status: CheckupStatus;
  reminder_offset_days: number;
  checkup_items: CheckupItemRow[] | null;
  attachments: AttachmentRow[] | null;
}

interface LogRow {
  id: string;
  type: LogType;
  value_json: { value?: string | number; secondaryValue?: string | number };
  logged_at: string;
}

export async function queueCloudWrite(write: QueuedWrite): Promise<void> {
  await enqueueWrite(write);
  await flushQueue();
}

export async function flushQueue(): Promise<void> {
  await withQueueLock(async () => {
    if (!supabase) return;
    const network = await NetInfo.fetch();
    if (!network.isConnected) return;
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;

    const queued = await readQueue();
    const failed: QueuedWrite[] = [];
    let firstError: Error | null = null;
    for (const write of queued) {
      try {
        const result = write.operation === "delete"
          ? await supabase.from(write.table).delete().match(write.payload)
          : await supabase.from(write.table).upsert(write.payload, { onConflict: write.onConflict });
        if (result.error) {
          failed.push(write);
          if (!firstError) firstError = new Error(result.error.message);
        }
      } catch (error) {
        failed.push(write);
        firstError ??= error instanceof Error ? error : new Error("Cloud sync failed.");
      }
    }
    await replaceQueue(failed);
    if (firstError) throw firstError;
  });
}

export async function fetchPregnancyData(pregnancyId: string): Promise<Partial<AppData>> {
  if (!supabase) return {};
  const { data: { session } } = await supabase.auth.getSession();
  const [pregnancyResult, checkupResult, logResult] = await Promise.all([
    supabase.from("pregnancies").select("*").eq("id", pregnancyId).single(),
    supabase.from("checkups").select("*, checkup_items(*), attachments(*)").eq("pregnancy_id", pregnancyId).order("scheduled_at"),
    supabase.from("log_entries").select("*").eq("pregnancy_id", pregnancyId).order("logged_at", { ascending: false }),
  ]);
  if (pregnancyResult.error) throw pregnancyResult.error;
  if (checkupResult.error) throw checkupResult.error;
  if (logResult.error) throw logResult.error;
  const reminderFireTimes = new Map<string, string>();
  if (session) {
    const { data: reminders, error } = await supabase.from("reminders")
      .select("milestone_key, fire_at")
      .eq("pregnancy_id", pregnancyId)
      .eq("user_id", session.user.id);
    if (error) throw error;
    const reminderRows: { milestone_key: string | null; fire_at: string }[] = reminders ?? [];
    for (const reminder of reminderRows) {
      if (reminder.milestone_key) reminderFireTimes.set(reminder.milestone_key, reminder.fire_at);
    }
  }

  const checkupRows: CheckupRow[] = checkupResult.data ?? [];
  const logRows: LogRow[] = logResult.data ?? [];
  return {
    pregnancy: {
      id: pregnancyResult.data.id,
      dueDate: pregnancyResult.data.due_date,
      lmpDate: pregnancyResult.data.lmp_date ?? "",
      guidelineSet: pregnancyResult.data.guideline_set,
      consented: true,
      ownerUserId: pregnancyResult.data.owner_user_id,
    },
    checkups: checkupRows.map((row) => {
      const fireAt = reminderFireTimes.get(row.id);
      return {
        id: row.id,
        scheduledAt: row.scheduled_at,
        label: row.label ?? "Pregnancy checkup",
        location: row.location ?? "",
        clinician: row.clinician ?? "",
        notes: row.notes ?? "",
        status: row.status,
        results: {
          bloodPressure: row.results_json?.bloodPressure ?? "",
          weight: row.results_json?.weight ?? "",
          fundalHeight: row.results_json?.fundalHeight ?? "",
          urinalysis: row.results_json?.urinalysis ?? "",
          ultrasoundNotes: row.results_json?.ultrasoundNotes ?? "",
        },
        guidelineReminderDaysBefore: row.reminder_offset_days,
        items: (row.checkup_items ?? []).map((item) => ({
          id: item.item_key,
          label: item.label,
          done: item.done,
          result: item.result_text ?? "",
        })),
        attachmentUrls: (row.attachments ?? []).map((attachment) => attachment.file_url),
        reminderDaysBefore: fireAt
          ? Math.max(0, Math.round((new Date(row.scheduled_at).getTime() - new Date(fireAt).getTime()) / 86400000))
          : undefined,
      };
    }),
    logs: logRows.map((row) => ({
      id: row.id,
      type: row.type,
      value: String(row.value_json?.value ?? ""),
      secondaryValue: row.value_json?.secondaryValue ? String(row.value_json.secondaryValue) : undefined,
      loggedAt: row.logged_at,
    })),
  };
}
