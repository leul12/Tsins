import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { AppData, Checkup, CheckupResults, CheckupStatus, LogType } from "../types";
import { createUuid } from "./ids";
import { applyPending, coalesce, isPermanentFailure, QueuedWrite, RemoteRows } from "./queue";
import { supabase } from "./supabase";

const QUEUE_KEY = "tsins-agar:sync-queue:v2";
const FLUSH_DELAY_MS = 800;

interface CheckupItemRow {
  item_key: string;
  label: string;
  done: boolean;
  result_text: string | null;
}

interface CheckupRow {
  id: string;
  scheduled_at: string;
  date_confirmed?: boolean;
  label: string;
  location: string | null;
  clinician: string | null;
  notes: string | null;
  results_json: Partial<CheckupResults> | null;
  status: CheckupStatus;
  reminder_offset_days?: number;
  checkup_items: CheckupItemRow[] | null;
  attachments: { file_url: string }[] | null;
}

interface LogRow {
  id: string;
  type: LogType;
  value_json: { value?: string | number; secondaryValue?: string | number };
  logged_at: string;
}

interface PregnancyRow {
  id: string;
  owner_user_id: string;
  due_date: string;
  initial_due_date: string | null;
  lmp_date: string | null;
  guideline_set: string;
  clinician_gestational_week: number | null;
  clinician_gestational_day: number | null;
  clinician_assessed_on: string | null;
}

export class PregnancyUnavailableError extends Error {
  constructor() {
    super("This shared pregnancy is no longer available to your account.");
  }
}

// `pending` is updated synchronously, so a refresh that finishes a moment after
// an edit always sees that edit. Storage is only a copy for the next launch.
let pending: QueuedWrite[] = [];
let loaded: Promise<void> | null = null;
let persisting: Promise<void> = Promise.resolve();
let flushing: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let completedWrites = 0;
let reportIssue: (message: string) => void = () => undefined;
let reportPending: (waiting: boolean) => void = () => undefined;

export function onSyncIssue(listener: (message: string) => void): void {
  reportIssue = listener;
}

/** Tells the listener whether any change is still waiting to reach the cloud. */
export function onPendingChange(listener: (waiting: boolean) => void): void {
  reportPending = listener;
  listener(pending.length > 0);
}

export function loadQueue(): Promise<void> {
  loaded ??= AsyncStorage.getItem(QUEUE_KEY).then((stored) => {
    const saved = stored ? JSON.parse(stored) as QueuedWrite[] : [];
    pending = pending.reduce(coalesce, saved);
    reportPending(pending.length > 0);
  });
  return loaded;
}

function persist(): Promise<void> {
  reportPending(pending.length > 0);
  const write = () => loadQueue().then(() => AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(pending)));
  persisting = persisting.then(write, write);
  return persisting;
}

export function hasPendingWrites(): boolean {
  return pending.length > 0;
}

export async function clearQueue(): Promise<void> {
  await loadQueue();
  if (flushTimer) clearTimeout(flushTimer);
  pending = [];
  await persist();
}

/** Saves a change for the cloud and sends it shortly after the last edit. */
export function queueCloudWrite(write: Omit<QueuedWrite, "id">): void {
  pending = coalesce(pending, { ...write, id: createUuid() });
  persist().catch(() => reportIssue("This change could not be saved for syncing. Please try again."));
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushQueue().catch(() => reportIssue("Some changes could not sync yet. They remain saved on this device."));
  }, FLUSH_DELAY_MS);
}

export async function flushQueue(): Promise<void> {
  // Wait for a running flush, then send anything that arrived while it ran.
  while (flushing) await flushing.catch(() => undefined);
  flushing = sendPending().finally(() => { flushing = null; });
  return flushing;
}

async function sendPending(): Promise<void> {
  if (!supabase) return;
  await loadQueue();
  if (pending.length === 0) return;
  const network = await NetInfo.fetch();
  if (!network.isConnected) return;
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return;

  for (const write of [...pending]) {
    const table = supabase.from(write.table);
    const { error, status } = write.operation === "delete"
      ? await table.delete().match(write.key)
      : write.operation === "update"
        ? await table.update(write.values).match(write.key)
        : await table.upsert({ ...write.key, ...write.values }, { onConflict: write.onConflict });
    if (error && !isPermanentFailure(status)) throw new Error(error.message);
    if (error) reportIssue("One change was not accepted by the shared pregnancy and was not shared.");
    completedWrites += 1;
    // An edit made while this was sending has a new id and stays queued.
    pending = pending.filter((item) => item.id !== write.id);
    await persist();
  }
}

/** Queues only the parts of a visit that changed. */
export function queueCheckupChange(pregnancyId: string, userId: string | null, before: Checkup, after: Checkup): void {
  const values: Record<string, unknown> = {};
  if (before.scheduledAt !== after.scheduledAt) values.scheduled_at = after.scheduledAt;
  if (before.dateConfirmed !== after.dateConfirmed) values.date_confirmed = Boolean(after.dateConfirmed);
  if (before.label !== after.label) values.label = after.label;
  if (before.location !== after.location) values.location = after.location;
  if (before.clinician !== after.clinician) values.clinician = after.clinician;
  if (before.notes !== after.notes) values.notes = after.notes;
  if (before.status !== after.status) values.status = after.status;
  if (JSON.stringify(before.results) !== JSON.stringify(after.results)) values.results_json = after.results;
  if (Object.keys(values).length > 0) {
    queueCloudWrite({ table: "checkups", operation: "update", key: { id: after.id }, values });
  }
  after.items.forEach((item) => {
    const previous = before.items.find((candidate) => candidate.id === item.id);
    const itemValues: Record<string, unknown> = {};
    if (previous?.done !== item.done) itemValues.done = item.done;
    if (previous?.result !== item.result) itemValues.result_text = item.result;
    if (Object.keys(itemValues).length === 0) return;
    queueCloudWrite({
      table: "checkup_items",
      operation: "update",
      key: { checkup_id: after.id, item_key: item.id },
      values: itemValues,
    });
  });
  const reminderChanged = before.reminderDaysBefore !== after.reminderDaysBefore
    || (after.reminderDaysBefore !== undefined && before.scheduledAt !== after.scheduledAt);
  if (!userId || !reminderChanged) return;
  const key = { pregnancy_id: pregnancyId, user_id: userId, milestone_key: after.id };
  if (after.reminderDaysBefore === undefined) {
    queueCloudWrite({ table: "reminders", operation: "delete", key, values: {} });
    return;
  }
  const fireAt = new Date(after.scheduledAt);
  fireAt.setDate(fireAt.getDate() - after.reminderDaysBefore);
  queueCloudWrite({
    table: "reminders",
    operation: "upsert",
    key,
    values: { fire_at: fireAt.toISOString() },
    onConflict: "pregnancy_id,user_id,milestone_key",
  });
}

export function checkupInsertRow(pregnancyId: string, checkup: Checkup): Record<string, unknown> {
  return {
    pregnancy_id: pregnancyId,
    scheduled_at: checkup.scheduledAt,
    date_confirmed: Boolean(checkup.dateConfirmed),
    label: checkup.label,
    location: checkup.location,
    clinician: checkup.clinician,
    notes: checkup.notes,
    results_json: checkup.results,
    status: checkup.status,
    reminder_offset_days: checkup.guidelineReminderDaysBefore,
  };
}

/** The pregnancy this account belongs to. An owned one wins over a shared one. */
export async function findMembership(userId: string): Promise<string | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from("members")
    .select("pregnancy_id, role, joined_at")
    .eq("user_id", userId)
    .order("joined_at", { ascending: false });
  if (error) throw new Error(error.message);
  const rows: { pregnancy_id: string; role: string }[] = data ?? [];
  return (rows.find((row) => row.role === "owner") ?? rows[0])?.pregnancy_id ?? null;
}

export async function fetchPregnancyData(pregnancyId: string): Promise<Partial<AppData>> {
  await loadQueue();
  for (let attempt = 0; ; attempt += 1) {
    const writesBefore = completedWrites;
    const rows = await fetchRows(pregnancyId);
    // A write that landed mid-fetch may be missing from these rows, so ask again.
    if (completedWrites !== writesBefore && attempt < 3) continue;
    return toAppData(applyPending(rows, pending));
  }
}

async function fetchRows(pregnancyId: string): Promise<RemoteRows> {
  if (!supabase) throw new Error("Cloud sync is not configured.");
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Sign in again to refresh shared data.");
  const [pregnancy, checkups, logs, reminders] = await Promise.all([
    supabase.from("pregnancies").select("*").eq("id", pregnancyId).maybeSingle(),
    supabase.from("checkups").select("*, checkup_items(*), attachments(*)").eq("pregnancy_id", pregnancyId).order("scheduled_at"),
    supabase.from("log_entries").select("*").eq("pregnancy_id", pregnancyId).order("logged_at", { ascending: false }),
    supabase.from("reminders").select("pregnancy_id, user_id, milestone_key, fire_at").eq("pregnancy_id", pregnancyId).eq("user_id", session.user.id),
  ]);
  const error = pregnancy.error ?? checkups.error ?? logs.error ?? reminders.error;
  if (error) throw new Error(error.message);
  if (!pregnancy.data) throw new PregnancyUnavailableError();
  return {
    pregnancy: pregnancy.data,
    checkups: checkups.data ?? [],
    logs: logs.data ?? [],
    reminders: reminders.data ?? [],
  };
}

function toAppData(rows: RemoteRows): Partial<AppData> {
  const pregnancy = rows.pregnancy as unknown as PregnancyRow;
  const checkupRows = rows.checkups as unknown as CheckupRow[];
  const logRows = rows.logs as unknown as LogRow[];
  const reminderFireTimes = new Map(rows.reminders.map((row) => [String(row.milestone_key), String(row.fire_at)]));
  return {
    pregnancy: {
      id: pregnancy.id,
      dueDate: pregnancy.due_date,
      initialDueDate: pregnancy.initial_due_date ?? pregnancy.due_date,
      clinicianDating: pregnancy.clinician_gestational_week == null
        || pregnancy.clinician_gestational_day == null
        || !pregnancy.clinician_assessed_on
        ? undefined
        : {
          gestationalWeeks: pregnancy.clinician_gestational_week,
          gestationalDays: pregnancy.clinician_gestational_day,
          assessedOn: pregnancy.clinician_assessed_on,
        },
      lmpDate: pregnancy.lmp_date ?? "",
      guidelineSet: pregnancy.guideline_set,
      consented: true,
      ownerUserId: pregnancy.owner_user_id,
    },
    checkups: checkupRows.map((row) => {
      const fireAt = reminderFireTimes.get(row.id);
      return {
        id: row.id,
        scheduledAt: new Date(row.scheduled_at).toISOString(),
        dateConfirmed: Boolean(row.date_confirmed),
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
        guidelineReminderDaysBefore: row.reminder_offset_days ?? 2,
        items: (row.checkup_items ?? []).map((item) => ({
          id: item.item_key,
          label: item.label,
          done: item.done,
          result: item.result_text ?? "",
        })).sort((a, b) => a.label.localeCompare(b.label)),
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
    })).sort((a, b) => b.loggedAt.localeCompare(a.loggedAt)),
  };
}

/** Creates a cloud pregnancy from what is on this phone. Undone if any step fails. */
export async function uploadLocalPregnancy(local: AppData, userId: string): Promise<string> {
  if (!supabase || !local.pregnancy) throw new Error("There is no pregnancy on this phone to share.");
  const { pregnancy } = local;
  const { data: created, error } = await supabase.from("pregnancies").insert({
    owner_user_id: userId,
    due_date: pregnancy.dueDate,
    initial_due_date: pregnancy.initialDueDate ?? pregnancy.dueDate,
    lmp_date: pregnancy.lmpDate || null,
    guideline_set: pregnancy.guidelineSet,
    clinician_gestational_week: pregnancy.clinicianDating?.gestationalWeeks ?? null,
    clinician_gestational_day: pregnancy.clinicianDating?.gestationalDays ?? null,
    clinician_assessed_on: pregnancy.clinicianDating?.assessedOn ?? null,
  }).select("id").single();
  if (error) throw new Error(error.message);
  const pregnancyId: string = created.id;
  const check = (result: { error: { message: string } | null }) => {
    if (result.error) throw new Error(result.error.message);
  };
  try {
    // The database adds a suggested schedule; this phone already has its own copy.
    check(await supabase.from("checkups").delete().eq("pregnancy_id", pregnancyId));
    const visits = local.checkups.map((checkup) => ({ checkup, id: createUuid() }));
    if (visits.length > 0) {
      check(await supabase.from("checkups").insert(
        visits.map(({ checkup, id }) => ({ id, ...checkupInsertRow(pregnancyId, checkup) })),
      ));
    }
    const items = visits.flatMap(({ checkup, id }) => checkup.items.map((item) => ({
      checkup_id: id, item_key: item.id, label: item.label, done: item.done, result_text: item.result,
    })));
    if (items.length > 0) check(await supabase.from("checkup_items").insert(items));
    if (local.logs.length > 0) {
      check(await supabase.from("log_entries").insert(local.logs.map((log) => ({
        id: createUuid(),
        pregnancy_id: pregnancyId,
        user_id: userId,
        type: log.type,
        value_json: { value: log.value, secondaryValue: log.secondaryValue },
        logged_at: log.loggedAt,
      }))));
    }
  } catch (caught) {
    await supabase.from("pregnancies").delete().eq("id", pregnancyId);
    throw caught;
  }
  return pregnancyId;
}
