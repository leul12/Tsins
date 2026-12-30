import React, { useEffect, useMemo, useState } from "react";
import "react-native-url-polyfill/auto";
import {
  AppState,
  AppStateStatus,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import NetInfo from "@react-native-community/netinfo";
import * as DocumentPicker from "expo-document-picker";
import * as ExpoLinking from "expo-linking";
import { StatusBar } from "expo-status-bar";
import * as Notifications from "expo-notifications";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import * as Sentry from "@sentry/react-native";
import { LineChart } from "react-native-gifted-charts";
import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import Svg, { Path } from "react-native-svg";
import { AppData, Checkup, CheckupItem, EMPTY_DATA, LogEntry, LogType, ScreenName } from "./src/types";
import { buildSchedule, dueDateFromGestationalAge, dueDateFromLmp, gestationalAgeFromDueDate, gestationalWeek, reminderTime, uniqueScheduledAt } from "./src/lib/dates";
import { createUuid } from "./src/lib/ids";
import { hasWarningSign, isUrgentBloodPressure, parseMeasurement } from "./src/lib/safety";
import { clearCache, clearCloudConsent, hasCloudConsent, readCache, saveCloudConsent, writeCache } from "./src/lib/cache";
import {
  checkupInsertRow,
  clearQueue,
  fetchPregnancyData,
  findMembership,
  flushQueue,
  hasPendingWrites,
  loadQueue,
  onPendingChange,
  onSyncIssue,
  PregnancyUnavailableError,
  queueCheckupChange,
  queueCloudWrite,
  uploadLocalPregnancy,
} from "./src/lib/sync";
import { sentryDsn, supabase } from "./src/lib/supabase";

Sentry.init({ dsn: sentryDsn, enabled: Boolean(sentryDsn) });
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

const warningSigns = [
  "Bleeding",
  "Severe pain",
  "Severe headache",
  "Blurred vision",
  "Reduced fetal movement",
  "Fluid leaking",
  "Fever",
  "Fits or convulsions",
  "Difficulty breathing",
];
// Email links open this page on the website, which works on any device and does
// not depend on the app being installed.
const AUTH_PAGE_URL = "https://tsinsagar.com/auth/";
const PRIVACY_URL = "https://tsinsagar.com/privacy/";
const MIN_PASSWORD = 8;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

interface Account { id: string; email: string }
interface Credentials { mode: "signup" | "signin"; name: string; email: string; password: string }
const NO_CREDENTIALS: Credentials = { mode: "signup", name: "", email: "", password: "" };

class ConfirmEmailError extends Error {
  constructor() {
    super("We sent you an email. Open its link to confirm your address, then come back and continue. If you already had an account, sign in instead.");
  }
}
const guidelineSet = process.env.EXPO_PUBLIC_GUIDELINE_SET || "ethiopia";
const tabs: { key: ScreenName; label: string; icon: string }[] = [
  { key: "timeline", label: "Timeline", icon: "⌂" },
  { key: "checkup", label: "Visits", icon: "▣" },
  { key: "logs", label: "Logs", icon: "＋" },
  { key: "settings", label: "Settings", icon: "⚙" },
];

function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40" fill="none">
      <Path
        d="M20 34S5 25.7 5 15.6C5 10.5 8.7 7 13 7c3.3 0 5.7 2 7 4.6C21.3 9 24 7 27.2 7 31.5 7 35 10.5 35 15.6 35 25.7 20 34 20 34Z"
        fill="#245C4D"
      />
      <Path
        d="M13 21h4l2-5 3.2 9 2-4H29"
        stroke="#F8F7F1"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}

function AppContent() {
  const [data, setData] = useState<AppData>(EMPTY_DATA);
  const [screen, setScreen] = useState<ScreenName>("onboarding");
  const [selectedCheckup, setSelectedCheckup] = useState<string | null>(null);
  const [checkupReturn, setCheckupReturn] = useState<"timeline" | "list">("timeline");
  const [triageReturn, setTriageReturn] = useState<ScreenName>("logs");
  const [notice, setNotice] = useState("");
  const [online, setOnline] = useState(true);
  const [waiting, setWaiting] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [cloudConsent, setCloudConsent] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);

  const pregnancyId = data.pregnancy?.id ?? null;
  const isCloudPregnancy = Boolean(pregnancyId && !pregnancyId.startsWith("local-"));
  const isShared = Boolean(supabase && account && cloudConsent && isCloudPregnancy);
  // Falls back to the last signed-in user, so edits made after a session expires still sync later.
  const userId = account?.id ?? data.cloudUserId ?? null;
  const isOwner = !isCloudPregnancy || data.pregnancy?.ownerUserId === userId;

  const forgetDevice = async () => {
    await Notifications.cancelAllScheduledNotificationsAsync();
    await clearQueue();
    await clearCache();
    setCloudConsent(false);
    setSelectedCheckup(null);
    setData(EMPTY_DATA);
    setScreen("onboarding");
  };

  const refreshShared = async (id: string) => {
    try {
      const remote = await fetchPregnancyData(id);
      setData((current) => current.pregnancy?.id === id ? { ...current, ...remote } : current);
    } catch (error) {
      if (error instanceof PregnancyUnavailableError) {
        // The owner removed this member or deleted the pregnancy.
        await forgetDevice();
        setNotice("This shared pregnancy is no longer available to your account.");
        return;
      }
      throw error;
    }
  };

  const openPregnancy = async (id: string) => {
    const remote = await fetchPregnancyData(id);
    const session = await supabase?.auth.getSession();
    setData((current) => ({
      ...EMPTY_DATA,
      ...remote,
      cloudUserId: session?.data.session?.user.id,
      clinicPhone: current.clinicPhone,
      reminders: current.reminders,
      prePregnancyBmi: current.prePregnancyBmi,
    }));
    setSelectedCheckup(null);
    setNotice("");
    setScreen("timeline");
  };

  useEffect(() => {
    let active = true;
    onSyncIssue((message) => { if (active) setNotice(message); });
    onPendingChange((value) => { if (active) setWaiting(value); });
    void (async () => {
      const [cached] = await Promise.all([readCache(), loadQueue()]);
      if (!active) return;
      setData(cached);
      if (cached.pregnancy) setScreen("timeline");
      setHydrated(true);
      if (!supabase) return;
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || !active) return;
      setAccount({ id: session.user.id, email: session.user.email ?? "" });
      const consentGiven = await hasCloudConsent(session.user.id);
      if (!active) return;
      setCloudConsent(consentGiven);
      if (!consentGiven || cached.pregnancy) return;
      const membership = await findMembership(session.user.id);
      if (membership && active) await openPregnancy(membership);
    })().catch((error: unknown) => {
      Sentry.captureException(error);
      if (!active) return;
      setHydrated(true);
      setNotice("Cloud sync is unavailable. Your saved device data is still available.");
    });

    const networkSubscription = NetInfo.addEventListener((state) => setOnline(state.isConnected === true));
    const client = supabase;
    // Token refreshes also arrive here, so this must never change the screen.
    const authSubscription = client?.auth.onAuthStateChange((_event, session) => {
      setAccount((current) => {
        if (!session) return null;
        return current?.id === session.user.id && current.email === session.user.email
          ? current
          : { id: session.user.id, email: session.user.email ?? "" };
      });
    });
    const appStateSubscription = client ? AppState.addEventListener("change", (state: AppStateStatus) => {
      if (state === "active") void client.auth.startAutoRefresh();
      else void client.auth.stopAutoRefresh();
    }) : null;
    if (client && AppState.currentState === "active") void client.auth.startAutoRefresh();
    return () => {
      active = false;
      authSubscription?.data.subscription.unsubscribe();
      networkSubscription();
      appStateSubscription?.remove();
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    void writeCache(data).catch((error: unknown) => Sentry.captureException(error));
  }, [data, hydrated]);

  useEffect(() => {
    const client = supabase;
    if (!client || !isShared || !pregnancyId || !online) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void flushQueue().catch(() => undefined).then(() => refreshShared(pregnancyId)).catch((error: unknown) => {
          Sentry.captureException(error);
          setNotice("Shared updates could not be refreshed yet.");
        });
      }, 400);
    };
    refresh();
    const inPregnancy = `pregnancy_id=eq.${pregnancyId}`;
    const channel = client.channel(`pregnancy-${pregnancyId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "pregnancies", filter: `id=eq.${pregnancyId}` }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "checkups", filter: inPregnancy }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "checkup_items" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "attachments" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "log_entries", filter: inPregnancy }, refresh)
      .subscribe();
    // Also catches anything missed while the phone was asleep.
    const appStateSubscription = AppState.addEventListener("change", (state: AppStateStatus) => {
      if (state === "active") refresh();
    });
    return () => {
      if (timer) clearTimeout(timer);
      appStateSubscription.remove();
      void client.removeChannel(channel);
    };
  }, [pregnancyId, isShared, online]);

  // Keeps scheduled notifications in step with visit dates, status and preferences.
  const reminderPlan = useMemo(() => JSON.stringify([
    data.reminders,
    data.pregnancy?.dueDate,
    data.checkups.map((visit) => [visit.id, visit.scheduledAt, visit.status, visit.label, visit.reminderDaysBefore]),
  ]), [data.reminders, data.pregnancy?.dueDate, data.checkups]);
  useEffect(() => {
    if (!hydrated || !data.reminders.enabled || !data.pregnancy) return;
    const timer = setTimeout(() => {
      void scheduleReminders().catch((error: unknown) => {
        Sentry.captureException(error);
        setNotice("Reminders could not be updated. Open Reminders to try again.");
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [reminderPlan, hydrated]);

  const activeCheckup = useMemo(
    () => data.checkups.find((checkup) => checkup.id === selectedCheckup) ?? null,
    [data.checkups, selectedCheckup],
  );
  const currentWeek = data.pregnancy ? gestationalWeek(data.pregnancy.dueDate) : 1;
  const navigate = (next: ScreenName) => {
    setNotice("");
    setScreen(next);
  };
  const openTab = (next: ScreenName) => {
    setSelectedCheckup(null);
    navigate(next);
  };
  const openCheckup = (id: string, from: "timeline" | "list") => {
    setCheckupReturn(from);
    setSelectedCheckup(id);
    navigate("checkup");
  };
  const closeCheckup = () => {
    setSelectedCheckup(null);
    navigate(checkupReturn === "list" ? "checkup" : "timeline");
  };
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      // Let Android close the app only from the top-level screens.
      if (screen === "timeline" || screen === "onboarding") return false;
      if (screen === "checkup" && activeCheckup) closeCheckup();
      else navigate(screen === "triage" ? triageReturn : "timeline");
      return true;
    });
    return () => subscription.remove();
  }, [screen, triageReturn, activeCheckup, checkupReturn]);

  const updateCheckup = (updated: Checkup) => {
    const previous = data.checkups.find((item) => item.id === updated.id);
    if (!previous) return;
    const next = previous.scheduledAt === updated.scheduledAt ? updated : {
      ...updated,
      scheduledAt: uniqueScheduledAt(
        updated.scheduledAt,
        data.checkups.filter((item) => item.id !== updated.id).map((item) => item.scheduledAt),
      ),
    };
    setData((current) => ({
      ...current,
      checkups: current.checkups.map((item) => item.id === next.id ? next : item),
    }));
    if (isCloudPregnancy && pregnancyId) queueCheckupChange(pregnancyId, userId, previous, next);
  };

  const addCheckup = () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    const visit: Checkup = {
      id: createUuid(),
      scheduledAt: uniqueScheduledAt(tomorrow.toISOString(), data.checkups.map((item) => item.scheduledAt)),
      dateConfirmed: true,
      label: "New appointment",
      location: "",
      clinician: "",
      notes: "",
      status: "scheduled",
      items: [],
      results: { bloodPressure: "", weight: "", fundalHeight: "", urinalysis: "", ultrasoundNotes: "" },
      attachmentUrls: [],
      guidelineReminderDaysBefore: 1,
    };
    setData((current) => ({ ...current, checkups: [...current.checkups, visit] }));
    if (isCloudPregnancy && pregnancyId) {
      queueCloudWrite({
        table: "checkups",
        operation: "upsert",
        key: { id: visit.id },
        values: checkupInsertRow(pregnancyId, visit),
        onConflict: "id",
      });
    }
    openCheckup(visit.id, "list");
  };

  const removeCheckup = (checkup: Checkup) => {
    Alert.alert("Delete this visit?", isShared
      ? "It will be removed for everyone on this pregnancy, with its notes, results and attachments."
      : "Its notes and results will be removed from this phone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete visit",
        style: "destructive",
        onPress: () => {
          setData((current) => ({ ...current, checkups: current.checkups.filter((item) => item.id !== checkup.id) }));
          closeCheckup();
          if (!isCloudPregnancy) return;
          if (supabase && checkup.attachmentUrls.length > 0) {
            void supabase.storage.from("checkup-attachments").remove(checkup.attachmentUrls)
              .then(({ error }) => { if (error) Sentry.captureException(error); });
          }
          queueCloudWrite({ table: "checkups", operation: "delete", key: { id: checkup.id }, values: {} });
        },
      },
    ]);
  };

  const saveLog = (entry: LogEntry, urgent: boolean) => {
    setData((current) => ({ ...current, logs: [entry, ...current.logs] }));
    if (isCloudPregnancy && userId) {
      queueCloudWrite({
        table: "log_entries",
        operation: "upsert",
        key: { id: entry.id },
        values: {
          pregnancy_id: pregnancyId,
          user_id: userId,
          type: entry.type,
          value_json: { value: entry.value, secondaryValue: entry.secondaryValue },
          logged_at: entry.loggedAt,
        },
        onConflict: "id",
      });
    }
    if (urgent) {
      setTriageReturn("logs");
      setScreen("triage");
    } else {
      setNotice("Saved to your pregnancy log.");
    }
  };

  const removeLog = (entry: LogEntry) => {
    Alert.alert("Delete this entry?", isShared ? "It will be removed for everyone on this pregnancy." : "It will be removed from this phone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete entry",
        style: "destructive",
        onPress: () => {
          setData((current) => ({ ...current, logs: current.logs.filter((item) => item.id !== entry.id) }));
          if (isCloudPregnancy) queueCloudWrite({ table: "log_entries", operation: "delete", key: { id: entry.id }, values: {} });
        },
      },
    ]);
  };

  /** Signs in or creates an account. Throws ConfirmEmailError when the email must be confirmed first. */
  const authenticate = async (input: Credentials): Promise<Account> => {
    if (!supabase) throw new Error("Accounts are not available in this build.");
    const email = input.email.trim().toLowerCase();
    const { data: { session: existing } } = await supabase.auth.getSession();
    let session = existing;
    if (!session) {
      const result = input.mode === "signup"
        ? await supabase.auth.signUp({
          email,
          password: input.password,
          options: { data: { name: input.name.trim() }, emailRedirectTo: AUTH_PAGE_URL },
        })
        : await supabase.auth.signInWithPassword({ email, password: input.password });
      if (result.error) throw result.error;
      session = result.data.session;
    }
    if (!session) throw new ConfirmEmailError();
    const signedIn = { id: session.user.id, email: session.user.email ?? email };
    await saveCloudConsent(signedIn.id);
    setAccount(signedIn);
    setCloudConsent(true);
    return signedIn;
  };

  /** Opens the account's pregnancy. False when the account does not have one yet. */
  const signIn = async (input: Credentials): Promise<boolean> => {
    const signedIn = await authenticate(input);
    const membership = await findMembership(signedIn.id);
    if (membership) await openPregnancy(membership);
    return Boolean(membership);
  };

  const joinSharedPregnancy = async () => {
    if (!supabase || !account) throw new Error("Sign in before joining a shared pregnancy.");
    await callFunction("accept-partner-invite");
    const membership = await findMembership(account.id);
    if (!membership) throw new Error(`No invitation was found for ${account.email}. Ask your partner to check the email address they invited.`);
    // The join form requires agreement; without this the app would not sync until restarted.
    await saveCloudConsent(account.id);
    setCloudConsent(true);
    await openPregnancy(membership);
  };

  const createPregnancy = async (input: { dueDate: string; lmpDate: string; credentials: Credentials | null }) => {
    const dueDate = isValidDate(input.dueDate) ? input.dueDate : dueDateFromLmp(input.lmpDate);
    if (supabase && input.credentials) {
      const signedIn = await authenticate(input.credentials);
      // Never create a second pregnancy for an account that already has one.
      const membership = await findMembership(signedIn.id);
      if (membership) {
        await openPregnancy(membership);
        setNotice("Opened the pregnancy already saved to your account.");
        return;
      }
      const { data: created, error } = await supabase.from("pregnancies")
        .insert({
          owner_user_id: signedIn.id,
          due_date: dueDate,
          initial_due_date: dueDate,
          lmp_date: input.lmpDate || null,
          guideline_set: guidelineSet,
        })
        .select("id")
        .single();
      if (error) throw error;
      await openPregnancy(created.id);
      return;
    }
    setData((current) => ({
      ...EMPTY_DATA,
      clinicPhone: current.clinicPhone,
      pregnancy: {
        id: `local-${Date.now()}`,
        dueDate,
        initialDueDate: dueDate,
        lmpDate: input.lmpDate,
        guidelineSet,
        consented: false,
      },
      checkups: guidelineSet === "ethiopia" ? buildSchedule(dueDate) : [],
    }));
    setScreen("timeline");
  };

  /** Adds an account to a pregnancy that so far exists only on this phone. */
  const connectAccount = async (input: Credentials) => {
    const signedIn = await authenticate(input);
    if (isCloudPregnancy) {
      // Unsent edits belong to whoever made them, so drop them for a different account.
      if (signedIn.id === data.cloudUserId) await flushQueue();
      else await clearQueue();
      const existing = await findMembership(signedIn.id);
      if (existing) {
        await openPregnancy(existing);
        return;
      }
      await clearQueue();
      setData(EMPTY_DATA);
      setScreen("onboarding");
      return;
    }
    const membership = await findMembership(signedIn.id);
    if (!membership) {
      const id = await uploadLocalPregnancy(data, signedIn.id);
      await openPregnancy(id);
      setNotice("Your pregnancy is now saved to your account. You can invite your partner.");
      return;
    }
    const replace = await confirm(
      "Open the pregnancy on your account?",
      "This account already has a pregnancy. Opening it removes the one saved only on this phone.",
      "Open account pregnancy",
    );
    if (replace) {
      await openPregnancy(membership);
      return;
    }
    await supabase?.auth.signOut({ scope: "local" });
    await clearCloudConsent(signedIn.id);
    setAccount(null);
    setCloudConsent(false);
  };

  const signOut = async () => {
    if (!supabase) return;
    await flushQueue().catch(() => undefined);
    const confirmed = await confirm(
      "Sign out?",
      hasPendingWrites()
        ? "Some changes have not synced yet and will be lost. Connect to the internet first to keep them."
        : "Your pregnancy stays in your account. It will be removed from this phone until you sign in again.",
      "Sign out",
    );
    if (!confirmed) return;
    await supabase.auth.signOut({ scope: "local" });
    setAccount(null);
    await forgetDevice();
  };

  const leavePregnancy = async () => {
    if (!supabase || !account || !pregnancyId) return;
    const confirmed = await confirm("Leave this pregnancy?", "You will no longer see it. The owner would need to invite you again.", "Leave");
    if (!confirmed) return;
    const { error } = await supabase.from("members").delete().match({ pregnancy_id: pregnancyId, user_id: account.id });
    if (error) throw error;
    await supabase.auth.signOut({ scope: "local" });
    setAccount(null);
    await forgetDevice();
  };

  const updateClinicianDating = async (dating: { gestationalWeeks: number; gestationalDays: number; assessedOn: string } | null) => {
    const pregnancy = data.pregnancy;
    if (!pregnancy) return;
    const initialDueDate = pregnancy.initialDueDate ?? pregnancy.dueDate;
    const dueDate = dating
      ? dueDateFromGestationalAge(dating.gestationalWeeks, dating.gestationalDays, dating.assessedOn)
      : initialDueDate;
    setData((current) => current.pregnancy ? {
      ...current,
      pregnancy: { ...current.pregnancy, dueDate, initialDueDate, clinicianDating: dating ?? undefined },
    } : current);
    if (!isCloudPregnancy) return;
    queueCloudWrite({
      table: "pregnancies",
      operation: "update",
      key: { id: pregnancy.id },
      values: {
        due_date: dueDate,
        initial_due_date: initialDueDate,
        clinician_gestational_week: dating?.gestationalWeeks ?? null,
        clinician_gestational_day: dating?.gestationalDays ?? null,
        clinician_assessed_on: dating?.assessedOn ?? null,
      },
    });
  };

  const addAttachment = async (checkup: Checkup) => {
    if (!supabase || !isShared || !pregnancyId) {
      Alert.alert("Account needed", "Create an account or sign in from Settings to attach files.");
      return;
    }
    const selection = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (selection.canceled) return;
    const asset = selection.assets[0];
    if ((asset.size ?? 0) > MAX_ATTACHMENT_BYTES) throw new Error("Choose a file smaller than 10 MB.");
    // A visit added moments ago has to reach the server before its files.
    await flushQueue();
    const objectPath = `${pregnancyId}/${checkup.id}/${Date.now()}-${asset.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const file = await fetch(asset.uri).then((response) => response.arrayBuffer());
    if (file.byteLength === 0) throw new Error("That file is empty or could not be read.");
    const bucket = supabase.storage.from("checkup-attachments");
    const { error: uploadError } = await bucket
      .upload(objectPath, file, { contentType: asset.mimeType ?? "application/octet-stream", upsert: false });
    if (uploadError) throw uploadError;
    const { error: recordError } = await supabase.from("attachments")
      .insert({ checkup_id: checkup.id, file_url: objectPath, type: asset.mimeType ?? "file" });
    if (recordError) {
      const { error: cleanupError } = await bucket.remove([objectPath]);
      if (cleanupError) Sentry.captureException(cleanupError);
      throw recordError;
    }
    setData((current) => ({
      ...current,
      checkups: current.checkups.map((item) => item.id === checkup.id && !item.attachmentUrls.includes(objectPath)
        ? { ...item, attachmentUrls: [...item.attachmentUrls, objectPath] }
        : item),
    }));
  };

  const openAttachment = async (path: string) => {
    if (!supabase || !isShared) throw new Error("Sign in before opening files.");
    const { data: signedFile, error } = await supabase.storage
      .from("checkup-attachments")
      .createSignedUrl(path, 5 * 60);
    if (error) throw error;
    await ExpoLinking.openURL(signedFile.signedUrl);
  };

  const scheduleReminders = async (): Promise<number> => {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "Pregnancy reminders",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    await Notifications.cancelAllScheduledNotificationsAsync();
    const now = new Date();
    const candidates: { fireAt: Date; title: string; body: string; week: number }[] = [];
    if (data.reminders.checkups) {
      data.checkups.filter((visit) => visit.status === "scheduled").forEach((visit) => {
        const daysBefore = visit.reminderDaysBefore ?? data.reminders.customDays ?? visit.guidelineReminderDaysBefore;
        candidates.push({
          fireAt: reminderTime(visit.scheduledAt, daysBefore),
          title: "Tsins Agar reminder",
          body: visit.dateConfirmed ? `Upcoming: ${visit.label}` : `Suggested around now: ${visit.label}. Check the date with your clinic.`,
          week: data.pregnancy ? gestationalWeek(data.pregnancy.dueDate, new Date(visit.scheduledAt)) : 1,
        });
      });
    }
    if (data.reminders.milestones && data.pregnancy) {
      const nextWeek = Math.min(41, currentWeek + 1);
      const fireAt = new Date(`${data.pregnancy.dueDate}T09:00:00`);
      fireAt.setDate(fireAt.getDate() - (41 - nextWeek) * 7 - 1);
      candidates.push({ fireAt, title: "Tsins Agar weekly milestone", body: `Week ${nextWeek} begins tomorrow.`, week: nextWeek });
    }
    const weekCounts = new Map<number, number>();
    const scheduled = candidates
      .filter((candidate) => candidate.fireAt > now)
      .sort((a, b) => a.fireAt.getTime() - b.fireAt.getTime())
      .filter((candidate) => {
        const count = weekCounts.get(candidate.week) ?? 0;
        weekCounts.set(candidate.week, count + 1);
        return count < 2;
      });
    for (const candidate of scheduled) {
      await Notifications.scheduleNotificationAsync({
        content: { title: candidate.title, body: candidate.body },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: candidate.fireAt },
      });
    }
    return scheduled.length;
  };

  const enableReminders = async () => {
    const permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted) {
      setNotice("Enable notifications in device settings to receive reminders.");
      return;
    }
    const count = await scheduleReminders();
    setData((current) => ({ ...current, reminders: { ...current.reminders, enabled: true } }));
    setNotice(`Scheduled ${count} reminder${count === 1 ? "" : "s"} on this device. They update when your visits change.`);
  };

  const disableReminders = async () => {
    await Notifications.cancelAllScheduledNotificationsAsync();
    setData((current) => ({ ...current, reminders: { ...current.reminders, enabled: false } }));
    setNotice("Reminders are off on this device.");
  };

  const exportPdf = async () => {
    const visits = data.checkups.slice().sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)).map((visit) => `
      <h2>${escapeHtml(visit.label)} — ${escapeHtml(formatVisitDate(visit))}</h2>
      <p>Status: ${escapeHtml(visit.status)} | Location: ${escapeHtml(visit.location || "—")} | Clinician: ${escapeHtml(visit.clinician || "—")}</p>
      <p>${escapeHtml(visit.notes || "")}</p>
      <p>BP: ${escapeHtml(visit.results.bloodPressure || "—")} | Weight: ${escapeHtml(visit.results.weight || "—")} kg | Fundal height: ${escapeHtml(visit.results.fundalHeight || "—")} cm | Urinalysis: ${escapeHtml(visit.results.urinalysis || "—")}</p>
      <p>Ultrasound notes: ${escapeHtml(visit.results.ultrasoundNotes || "—")}</p>
      <ul>${visit.items.map((item) => `<li>${item.done ? "✓" : "○"} ${escapeHtml(item.label)}: ${escapeHtml(item.result || "—")}</li>`).join("")}</ul>
    `).join("");
    const logs = data.logs.map((log) => `<li>${escapeHtml(new Date(log.loggedAt).toLocaleString())} — ${escapeHtml(formatLog(log))}</li>`).join("");
    const html = `<html><body style="font-family:Arial;padding:24px;color:#243530"><h1>Tsins Agar pregnancy summary</h1><p>Due date: ${escapeHtml(data.pregnancy?.dueDate ?? "")}</p><p>Tracking summary only — not medical advice.</p>${visits}<h2>Measurements and notes</h2><ul>${logs}</ul></body></html>`;
    const file = await Print.printToFileAsync({ html });
    await Sharing.shareAsync(file.uri, { mimeType: "application/pdf", dialogTitle: "Share pregnancy summary" });
  };

  const deleteData = () => {
    Alert.alert("Delete your data?", account
      ? "This permanently deletes your account and everything in it, and removes the data on this phone. If you own this pregnancy, your partner loses access too."
      : "This permanently deletes the pregnancy data on this phone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete data",
        style: "destructive",
        onPress: () => {
          void (async () => {
            if (supabase && account) {
              await callFunction("delete-account");
              await supabase.auth.signOut({ scope: "local" });
              setAccount(null);
            }
            await forgetDevice();
            setNotice(account ? "Your account and data were deleted." : "Device data deleted.");
          })().catch((error: unknown) => {
            Sentry.captureException(error);
            Alert.alert("Deletion failed", errorText(error, "Your data could not be fully deleted. Please retry."));
          });
        },
      },
    ]);
  };

  const failWith = (title: string, fallback: string) => (error: unknown) => {
    Sentry.captureException(error);
    Alert.alert(title, errorText(error, fallback));
  };

  const title = screen === "checkup" ? activeCheckup ? "Visit details" : "Visits"
    : screen === "invite" ? "Partner"
      : screen === "charts" ? "Your charts"
        : screen === "triage" ? "Urgent care"
          : screen === "reminders" ? "Reminders"
            : screen === "export" ? "Export summary"
              : screen === "settings" ? "Settings"
                : screen === "account" ? "Your account"
                  : screen === "logs" ? "Logs"
                    : screen === "timeline" ? "Your timeline" : "Tsins Agar";

  if (!hydrated) return <View style={styles.safe} />;

  return (
    <SafeAreaView style={[styles.safe, screen === "triage" && styles.safeTriage]}>
      <StatusBar style="dark" />
      {screen !== "onboarding" && screen !== "triage" && (
        <View style={styles.header}>
          <View style={styles.brandLockup}>
            <BrandMark size={34} />
            <View>
              <Text style={styles.brand}>TSINS AGAR</Text>
              <Text style={styles.headerTitle}>{title}</Text>
            </View>
          </View>
          <View style={styles.connection}>
            <View style={[styles.statusDot, { backgroundColor: online && !(isShared && waiting) ? colors.green : colors.orange }]} />
            <Text style={styles.connectionText}>{!online ? "Offline" : !isShared ? "This phone" : waiting ? "Not synced yet" : "Synced"}</Text>
          </View>
        </View>
      )}
      {notice ? (
        <Pressable accessibilityRole="button" accessibilityHint="Dismisses this message" style={styles.notice} onPress={() => setNotice("")}>
          <Text style={styles.noticeText}>{notice}  ×</Text>
        </Pressable>
      ) : null}
      <KeyboardAvoidingView style={styles.content} behavior="padding">
        {screen === "onboarding" && (
          <Onboarding account={account} onCreate={createPregnancy} onSignIn={signIn} onJoin={joinSharedPregnancy} />
        )}
        {screen === "timeline" && data.pregnancy && (
          <Timeline
            data={data}
            week={currentWeek}
            onOpenCheckup={(id) => openCheckup(id, "timeline")}
            onNavigate={navigate}
          />
        )}
        {screen === "checkup" && !activeCheckup && (
          <CheckupList checkups={data.checkups} onOpen={(id) => openCheckup(id, "list")} onAdd={addCheckup} />
        )}
        {screen === "checkup" && activeCheckup && (
          <CheckupDetail
            key={activeCheckup.id}
            checkup={activeCheckup}
            backLabel={checkupReturn === "list" ? "Back to visits" : "Back to timeline"}
            onChange={updateCheckup}
            onDelete={() => removeCheckup(activeCheckup)}
            onOpenAttachment={(path) => void openAttachment(path).catch(failWith("Could not open attachment", "The file is unavailable."))}
            onAddAttachment={() => void addAttachment(activeCheckup).catch(failWith("Upload failed", "The attachment could not be uploaded."))}
            onBack={closeCheckup}
          />
        )}
        {screen === "invite" && (
          <PartnerScreen
            pregnancyId={isShared ? pregnancyId : null}
            accountId={account?.id ?? null}
            isOwner={isOwner}
            onNeedAccount={() => navigate("account")}
            onLeave={() => void leavePregnancy().catch(failWith("Could not leave", "Please check your connection and try again."))}
          />
        )}
        {screen === "account" && <AccountScreen isCloudPregnancy={isCloudPregnancy} onConnect={connectAccount} />}
        {screen === "logs" && <LogForm logs={data.logs} onSave={saveLog} onDelete={removeLog} />}
        {screen === "charts" && <Charts data={data} bmi={data.prePregnancyBmi} onBmiChange={(bmi) => setData((current) => ({ ...current, prePregnancyBmi: bmi }))} />}
        {screen === "triage" && <Triage clinicPhone={data.clinicPhone ?? ""} onBack={() => navigate(triageReturn)} />}
        {screen === "reminders" && (
          <ReminderScreen
            data={data}
            onChange={(reminders) => setData((current) => ({ ...current, reminders }))}
            onEnable={() => void enableReminders().catch(failWith("Reminders not set", "Check notification permissions and try again."))}
            onDisable={() => void disableReminders().catch(failWith("Reminders not changed", "Please try again."))}
          />
        )}
        {screen === "export" && <ExportScreen onExport={() => void exportPdf().catch(failWith("Export failed", "The PDF could not be created."))} />}
        {screen === "settings" && (
          <Settings
            data={data}
            account={account}
            isShared={isShared}
            isOwner={isOwner}
            onClinicPhone={(clinicPhone) => setData((current) => ({ ...current, clinicPhone }))}
            onDelete={deleteData}
            onSignOut={() => void signOut().catch(failWith("Could not sign out", "Please try again."))}
            onNavigate={navigate}
            onUpdateDating={updateClinicianDating}
          />
        )}
      </KeyboardAvoidingView>
      {data.pregnancy && screen !== "triage" && screen !== "onboarding" && (
        <View style={styles.bottomBar}>
          {tabs.map((tab) => (
            <Pressable
              key={tab.key}
              accessibilityRole="tab"
              accessibilityLabel={tab.label}
              accessibilityState={{ selected: screen === tab.key }}
              style={styles.tab}
              onPress={() => openTab(tab.key)}
            >
              <Text style={[styles.tabIcon, screen === tab.key && styles.tabActive]}>{tab.icon}</Text>
              <Text style={[styles.tabLabel, screen === tab.key && styles.tabActive]}>{tab.label}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {screen !== "triage" && <Text style={styles.disclaimer}>Tracking and reminders only · Not medical advice</Text>}
    </SafeAreaView>
  );
}

function errorText(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string" && error.message) {
    return error.message;
  }
  return fallback;
}

/** Calls an Edge Function and surfaces the reason it gives when it refuses. */
async function callFunction(name: string, body?: Record<string, unknown>): Promise<void> {
  if (!supabase) throw new Error("Cloud sync is not configured.");
  const { error } = await supabase.functions.invoke(name, { method: "POST", body });
  if (!error) return;
  const response: unknown = "context" in error ? error.context : null;
  if (response && typeof response === "object" && "json" in response && typeof response.json === "function") {
    const details: unknown = await response.json().catch(() => null);
    if (details && typeof details === "object" && "error" in details && typeof details.error === "string") {
      throw new Error(details.error);
    }
  }
  throw new Error("Please check your connection and try again.");
}

function confirm(title: string, message: string, action: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: action, style: "destructive", onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

function CredentialFields({ value, onChange }: { value: Credentials; onChange: (value: Credentials) => void }) {
  const isNew = value.mode === "signup";
  return (
    <>
      {isNew && <Field label="Name" value={value.name} onChangeText={(name: string) => onChange({ ...value, name })} placeholder="Your name" autoComplete="name" textContentType="name" />}
      <Field label="Email" value={value.email} onChangeText={(email: string) => onChange({ ...value, email })} placeholder="you@example.com" keyboardType="email-address" autoComplete="email" textContentType="emailAddress" />
      <Field label="Password" value={value.password} onChangeText={(password: string) => onChange({ ...value, password })} placeholder={isNew ? `At least ${MIN_PASSWORD} characters` : "Your password"} secureTextEntry autoCapitalize="none" autoComplete={isNew ? "new-password" : "current-password"} textContentType={isNew ? "newPassword" : "password"} />
    </>
  );
}

function ConsentRow({ checked, onToggle }: { checked: boolean; onToggle: () => void }) {
  return (
    <>
      <Pressable style={styles.checkRow} onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked }}>
        <Text style={styles.checkbox}>{checked ? "☑" : "□"}</Text>
        <Text style={[styles.body, styles.flex]}>I agree that my pregnancy data is stored in my online account and visible to the partner I share it with.</Text>
      </Pressable>
      <Pressable accessibilityRole="link" onPress={() => void ExpoLinking.openURL(PRIVACY_URL)}><Text style={styles.linkSmall}>Read the privacy policy</Text></Pressable>
    </>
  );
}

function ForgotPassword({ email, onMessage }: { email: string; onMessage: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!supabase) return;
    if (!email.includes("@")) {
      onMessage("Enter your email above first.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo: AUTH_PAGE_URL });
      if (error) throw error;
      onMessage(`If ${email.trim()} has an account, a link to choose a new password is on its way. Then come back here to sign in.`);
    } catch (error) {
      onMessage(errorText(error, "The email could not be sent. Please try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Pressable accessibilityRole="button" disabled={busy} onPress={() => void send()}>
      <Text style={styles.linkSmall}>{busy ? "Sending…" : "Forgot your password, or never set one?"}</Text>
    </Pressable>
  );
}

function credentialProblem(value: Credentials, consent: boolean): string {
  if (!value.email.includes("@")) return "Enter your email address.";
  if (value.mode === "signup" && value.password.length < MIN_PASSWORD) return `Choose a password of at least ${MIN_PASSWORD} characters.`;
  if (!value.password) return "Enter your password.";
  return consent ? "" : "Tick the box to agree to online storage first.";
}

function Onboarding({ account, onCreate, onSignIn, onJoin }: {
  account: Account | null;
  onCreate: (input: { dueDate: string; lmpDate: string; credentials: Credentials | null }) => Promise<void>;
  onSignIn: (input: Credentials) => Promise<boolean>;
  onJoin: () => Promise<void>;
}) {
  const [path, setPath] = useState<"new" | "signin">("new");
  const [dueDate, setDueDate] = useState("");
  const [lmpDate, setLmpDate] = useState("");
  const [dateMode, setDateMode] = useState<"dueDate" | "lmpDate">("dueDate");
  const [credentials, setCredentials] = useState<Credentials>(NO_CREDENTIALS);
  const [useAccount, setUseAccount] = useState(true);
  const [consent, setConsent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const selectedDate = dateMode === "dueDate" ? dueDate : lmpDate;
  const selectedDateIsValid = isValidDate(selectedDate);
  const estimatedDueDate = selectedDateIsValid
    ? dateMode === "dueDate" ? dueDate : dueDateFromLmp(lmpDate)
    : "";
  const range = dateMode === "dueDate" ? { from: daysFromToday(-14), to: daysFromToday(280) } : { from: daysFromToday(-294), to: daysFromToday(0) };

  const run = async (work: () => Promise<void>, fallback: string) => {
    setLoading(true);
    setError("");
    setMessage("");
    try {
      await work();
    } catch (caught) {
      if (caught instanceof ConfirmEmailError) {
        // The next attempt signs in with the same details.
        setCredentials((current) => ({ ...current, mode: "signin" }));
        setMessage(caught.message);
      } else {
        setError(errorText(caught, fallback));
      }
    } finally {
      setLoading(false);
    }
  };

  const create = () => {
    if (!selectedDateIsValid) {
      setError("Choose your estimated due date or the first day of your last period.");
      return;
    }
    const withAccount = Boolean(supabase) && (Boolean(account) || useAccount);
    const problem = !withAccount ? "" : account ? consent ? "" : credentialProblem({ ...credentials, email: account.email, password: "signed-in" }, consent) : credentialProblem(credentials, consent);
    if (problem) {
      setError(problem);
      return;
    }
    void run(() => onCreate({
      dueDate: dateMode === "dueDate" ? dueDate : "",
      lmpDate: dateMode === "lmpDate" ? lmpDate : "",
      credentials: withAccount ? credentials : null,
    }), "Setup could not be completed.");
  };

  const signIn = () => {
    const details: Credentials = { ...credentials, mode: "signin" };
    const problem = credentialProblem(details, consent);
    if (problem) {
      setError(problem);
      return;
    }
    void run(async () => {
      if (!await onSignIn(details)) setMessage("You are signed in, but this account has no pregnancy yet.");
    }, "Sign-in failed.");
  };

  return (
    <ScrollView contentContainerStyle={styles.onboarding} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <View style={styles.onboardingHero}>
        <View style={styles.brandMark}><BrandMark size={38} /></View>
        <Text style={styles.heroEyebrow}>A SHARED SPACE FOR TWO</Text>
        <Text style={styles.heroTitle}>Make room for what’s ahead.</Text>
        <Text style={styles.muted}>Keep your checkups, milestones, and notes together, one week at a time.</Text>
      </View>

      {supabase && !account && (
        <View style={styles.dateModeRow}>
          <SegmentButton title="I’m new" caption="Set up a pregnancy" active={path === "new"} onPress={() => { setPath("new"); setCredentials((current) => ({ ...current, mode: "signup" })); setError(""); setMessage(""); }} />
          <SegmentButton title="Sign in" caption="Or I was invited" active={path === "signin"} onPress={() => { setPath("signin"); setError(""); setMessage(""); }} />
        </View>
      )}

      {account && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Signed in as {account.email}</Text>
          <Text style={styles.body}>If your partner invited this email address, join their pregnancy. Otherwise set up your own below.</Text>
          <ConsentRow checked={consent} onToggle={() => setConsent((value) => !value)} />
          <Button
            label="Join my partner’s pregnancy"
            disabled={loading}
            onPress={() => {
              if (!consent) {
                setError("Tick the box to agree to online storage first.");
                return;
              }
              void run(onJoin, "Could not join the shared pregnancy.");
            }}
          />
        </View>
      )}

      {path === "signin" && !account ? (
        <>
          <Text style={styles.sectionTitle}>Welcome back</Text>
          <Text style={styles.body}>Partners: open the link in your invitation email first to choose a password, then sign in here.</Text>
          <CredentialFields value={{ ...credentials, mode: "signin" }} onChange={(value) => setCredentials({ ...value, mode: "signin" })} />
          <ForgotPassword email={credentials.email} onMessage={setMessage} />
          <ConsentRow checked={consent} onToggle={() => setConsent((value) => !value)} />
          <FormMessages error={error} message={message} />
          <Button label={loading ? "Signing in…" : "Sign in"} onPress={signIn} disabled={loading} />
        </>
      ) : (
        <>
          <Text style={styles.sectionTitle}>Set up your pregnancy</Text>
          <View style={styles.dateCard}>
            <Text style={styles.cardTitle}>Which date do you know?</Text>
            <View style={styles.dateModeRow}>
              <SegmentButton title="Due date" caption="Estimated delivery date" active={dateMode === "dueDate"} onPress={() => { setDateMode("dueDate"); setError(""); }} />
              <SegmentButton title="Last period" caption="First day it started" active={dateMode === "lmpDate"} onPress={() => { setDateMode("lmpDate"); setError(""); }} />
            </View>
            <DateField
              label={dateMode === "dueDate" ? "Estimated due date" : "First day of last menstrual period"}
              value={selectedDateIsValid ? dateFromValue(selectedDate) : null}
              fallback={dateMode === "dueDate" ? daysFromToday(140) : daysFromToday(-28)}
              minimum={range.from}
              maximum={range.to}
              text={selectedDateIsValid ? formatDateLabel(selectedDate) : "Choose a date"}
              onChange={(date) => {
                if (dateMode === "dueDate") setDueDate(formatDateValue(date));
                else setLmpDate(formatDateValue(date));
                setError("");
              }}
            />
            <Text style={styles.helper}>This estimates the pregnancy week and suggests a visit schedule. If your clinic gives you a different age later, you can update it in Settings.</Text>
          </View>

          {selectedDateIsValid && (
            <View style={styles.timelinePreview}>
              <View style={styles.timelineWeekBadge}>
                <Text style={styles.timelineWeekLabel}>CURRENTLY</Text>
                <Text style={styles.timelineWeekValue}>Week {gestationalWeek(estimatedDueDate)}</Text>
              </View>
              <View style={styles.timelineDueDate}>
                <Text style={styles.timelineDueDateLabel}>ESTIMATED DUE DATE</Text>
                <Text style={styles.timelineDueDateValue}>{formatDateLabel(estimatedDueDate)}</Text>
              </View>
            </View>
          )}

          {supabase && !account && (
            <>
              <Text style={styles.sectionTitle}>Where should it be saved?</Text>
              <View style={styles.dateModeRow}>
                <SegmentButton title="My account" caption="Backed up, shareable" active={useAccount} onPress={() => { setUseAccount(true); setError(""); }} />
                <SegmentButton title="This phone only" caption="No account needed" active={!useAccount} onPress={() => { setUseAccount(false); setError(""); }} />
              </View>
              {useAccount ? (
                <>
                  <CredentialFields value={credentials} onChange={setCredentials} />
                  <ConsentRow checked={consent} onToggle={() => setConsent((value) => !value)} />
                </>
              ) : (
                <Text style={styles.helper}>Nothing is sent online. If you lose the phone or remove the app, the data is gone. You can add an account later in Settings.</Text>
              )}
            </>
          )}

          <FormMessages error={error} message={message} />
          <Button
            label={loading ? "Setting up…" : message && credentials.mode === "signin" ? "I’ve confirmed my email" : "Continue to your timeline"}
            onPress={create}
            disabled={loading || !selectedDateIsValid}
          />
          {!selectedDateIsValid && <Text style={styles.helperCenter}>Choose a date above to continue.</Text>}
        </>
      )}

      <View style={styles.disclaimerCard}>
        <Text style={styles.disclaimerTitle}>A note about care</Text>
        <Text style={styles.body}>Tsins Agar is for tracking and reminders only. It is not medical advice and does not diagnose or assess health.</Text>
      </View>
    </ScrollView>
  );
}

function FormMessages({ error, message }: { error: string; message: string }) {
  return (
    <>
      {message ? <View style={styles.card}><Text accessibilityLiveRegion="polite" style={styles.body}>{message}</Text></View> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </>
  );
}

function SegmentButton({ title, caption, active, onPress }: { title: string; caption: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.dateModeButton, active && styles.dateModeButtonActive]}
    >
      <Text style={[styles.dateModeTitle, active && styles.dateModeTitleActive]}>{title}</Text>
      <Text style={styles.dateModeCaption}>{caption}</Text>
    </Pressable>
  );
}

/** A button that opens the platform date (and optionally time) picker. */
function DateField({ label, value, fallback, text, minimum, maximum, withTime, onChange }: {
  label: string;
  value: Date | null;
  fallback: Date;
  text: string;
  minimum?: Date;
  maximum?: Date;
  withTime?: boolean;
  onChange: (date: Date) => void;
}) {
  const [draft, setDraft] = useState<Date | null>(null);
  const open = () => {
    const initial = value ?? fallback;
    if (Platform.OS !== "android") {
      setDraft(initial);
      return;
    }
    DateTimePickerAndroid.open({
      value: initial,
      mode: "date",
      minimumDate: minimum,
      maximumDate: maximum,
      onChange: (event, date) => {
        if (event.type !== "set" || !date) return;
        if (!withTime) {
          onChange(date);
          return;
        }
        const withInitialTime = new Date(date);
        withInitialTime.setHours(initial.getHours(), initial.getMinutes(), 0, 0);
        DateTimePickerAndroid.open({
          value: withInitialTime,
          mode: "time",
          onChange: (timeEvent, time) => {
            if (timeEvent.type !== "set" || !time) return;
            const chosen = new Date(date);
            chosen.setHours(time.getHours(), time.getMinutes(), 0, 0);
            onChange(chosen);
          },
        });
      },
    });
  };
  return (
    <>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${text}`}
        accessibilityHint="Opens the calendar"
        onPress={open}
        style={({ pressed }) => [styles.datePickerButton, pressed && styles.controlPressed]}
      >
        <View style={styles.dateIcon}><Text style={styles.dateIconText}>▦</Text></View>
        <Text style={[styles.datePickerValue, styles.flex]}>{text}</Text>
        <Text style={styles.datePickerArrow}>›</Text>
      </Pressable>
      {draft && (
        <Modal visible transparent animationType="slide" onRequestClose={() => setDraft(null)}>
          <View style={styles.dateModalBackdrop}>
            <View style={styles.dateModalSheet}>
              <Text style={styles.dateModalTitle}>{label}</Text>
              <DateTimePicker value={draft} mode={withTime ? "datetime" : "date"} display="spinner" minimumDate={minimum} maximumDate={maximum} onChange={(_event, date) => { if (date) setDraft(date); }} />
              <View style={styles.dateModalActions}>
                <Pressable style={styles.dateModalCancel} onPress={() => setDraft(null)}><Text style={styles.dateModalCancelText}>Cancel</Text></Pressable>
                <Pressable style={styles.dateModalConfirm} onPress={() => { onChange(draft); setDraft(null); }}><Text style={styles.dateModalConfirmText}>Use this date</Text></Pressable>
              </View>
            </View>
          </View>
        </Modal>
      )}
    </>
  );
}

function Timeline({ data, week, onOpenCheckup, onNavigate }: { data: AppData; week: number; onOpenCheckup: (id: string) => void; onNavigate: (screen: ScreenName) => void }) {
  const scheduled = data.checkups.filter((item) => item.status === "scheduled").sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const upcoming = scheduled.filter((item) => new Date(item.scheduledAt) >= startOfToday);
  const thisWeek = scheduled.filter((item) => gestationalWeek(data.pregnancy?.dueDate ?? "", new Date(item.scheduledAt)) === week);
  const age = data.pregnancy ? gestationalAgeFromDueDate(data.pregnancy.dueDate) : { weeks: 0, days: 0 };
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.weekCard}>
        <Text style={styles.weekEyebrow}>THIS WEEK</Text>
        <Text style={styles.weekNumber}>Week {week}</Text>
        <Text style={styles.weekSub}>{age.weeks} weeks, {age.days} days · {data.pregnancy?.clinicianDating ? "provider-confirmed" : "estimated"}</Text>
      </View>
      <Text style={styles.sectionTitle}>This week's checkups</Text>
      {thisWeek.length === 0 ? <Text style={styles.empty}>Nothing scheduled this week.</Text> : thisWeek.map((item) => <VisitCard key={item.id} checkup={item} onPress={() => onOpenCheckup(item.id)} />)}
      <Text style={styles.sectionTitle}>Upcoming</Text>
      {upcoming.length === 0 ? <Text style={styles.empty}>No upcoming visits.</Text> : upcoming.slice(0, 4).map((item) => <VisitCard key={item.id} checkup={item} onPress={() => onOpenCheckup(item.id)} />)}
      <Text style={styles.sectionTitle}>Week-by-week milestones</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.milestones}>
        {Array.from({ length: 41 }, (_, index) => index + 1).map((itemWeek) => (
          <View key={itemWeek} style={[styles.milestone, itemWeek === week && styles.milestoneCurrent]}>
            <Text style={[styles.milestoneWeek, itemWeek === week && styles.whiteText]}>W{itemWeek}</Text>
            {data.checkups.some((visit) => gestationalWeek(data.pregnancy?.dueDate ?? "", new Date(visit.scheduledAt)) === itemWeek) && <View style={styles.milestoneDot} />}
          </View>
        ))}
      </ScrollView>
      <Text style={styles.sectionTitle}>Shared tools</Text>
      <View style={styles.toolGrid}>
        <ToolButton label="Invite partner" onPress={() => onNavigate("invite")} />
        <ToolButton label="Charts" onPress={() => onNavigate("charts")} />
        <ToolButton label="Reminders" onPress={() => onNavigate("reminders")} />
        <ToolButton label="Export PDF" onPress={() => onNavigate("export")} />
      </View>
      <Text style={styles.helper}>{data.pregnancy?.clinicianDating ? "Updated due date" : "Estimated due date"}: {formatDateLabel(data.pregnancy?.dueDate ?? "")}</Text>
    </ScrollView>
  );
}

function CheckupList({ checkups, onOpen, onAdd }: { checkups: Checkup[]; onOpen: (id: string) => void; onAdd: () => void }) {
  const sorted = checkups.slice().sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Button label="Add a visit" onPress={onAdd} />
      <Text style={styles.sectionTitle}>All visits and screenings</Text>
      <Text style={styles.helper}>Suggested dates are only a guide. Your clinic's appointments come first: open a visit to set its real date.</Text>
      {sorted.length === 0 ? <Text style={styles.empty}>No visits yet.</Text> : sorted.map((checkup) => (
        <VisitCard key={checkup.id} checkup={checkup} onPress={() => onOpen(checkup.id)} />
      ))}
    </ScrollView>
  );
}

function CheckupDetail({ checkup, backLabel, onChange, onDelete, onAddAttachment, onOpenAttachment, onBack }: {
  checkup: Checkup;
  backLabel: string;
  onDelete: () => void;
  onChange: (checkup: Checkup) => void;
  onAddAttachment: () => void;
  onOpenAttachment: (path: string) => void;
  onBack: () => void;
}) {
  const change = (patch: Partial<Checkup>) => onChange({ ...checkup, ...patch });
  const changeItem = (item: CheckupItem, patch: Partial<CheckupItem>) => change({ items: checkup.items.map((current) => current.id === item.id ? { ...current, ...patch } : current) });
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Pressable accessibilityRole="button" onPress={onBack}><Text style={styles.link}>‹ {backLabel}</Text></Pressable>
      <Field label="Visit name" value={checkup.label} onChangeText={(label: string) => change({ label })} placeholder="Appointment" />
      <View style={styles.field}>
        <DateField
          label="Date and time"
          value={new Date(checkup.scheduledAt)}
          fallback={new Date()}
          withTime
          text={formatVisitDate(checkup)}
          onChange={(date) => change({ scheduledAt: date.toISOString(), dateConfirmed: true })}
        />
      </View>
      {!checkup.dateConfirmed && <Text style={styles.helper}>This is a suggested date. Tap it to enter the appointment your clinic gave you.</Text>}
      <Field label="Location" value={checkup.location} onChangeText={(location: string) => change({ location })} placeholder="Clinic or facility" />
      <Field label="Clinician" value={checkup.clinician} onChangeText={(clinician: string) => change({ clinician })} placeholder="Name" />
      <Field label="Visit notes" value={checkup.notes} onChangeText={(notes: string) => change({ notes })} placeholder="Add notes" multiline />
      <Text style={styles.sectionTitle}>Visit checklist and results</Text>
      <Field label="Blood pressure result" value={checkup.results.bloodPressure} onChangeText={(bloodPressure: string) => change({ results: { ...checkup.results, bloodPressure } })} placeholder="e.g. 120/80" />
      <Field label="Weight (kg)" value={checkup.results.weight} onChangeText={(weight: string) => change({ results: { ...checkup.results, weight } })} placeholder="Enter result" keyboardType="decimal-pad" />
      <Field label="Fundal height (cm)" value={checkup.results.fundalHeight} onChangeText={(fundalHeight: string) => change({ results: { ...checkup.results, fundalHeight } })} placeholder="Enter result" keyboardType="decimal-pad" />
      <Field label="Urinalysis" value={checkup.results.urinalysis} onChangeText={(urinalysis: string) => change({ results: { ...checkup.results, urinalysis } })} placeholder="Enter result / notes" />
      <Field label="Ultrasound notes" value={checkup.results.ultrasoundNotes} onChangeText={(ultrasoundNotes: string) => change({ results: { ...checkup.results, ultrasoundNotes } })} placeholder="Enter notes" multiline />
      {checkup.items.map((item) => (
        <View key={item.id} style={styles.checkItem}>
          <Pressable style={styles.checkItemTop} onPress={() => changeItem(item, { done: !item.done })}>
            <Text style={styles.checkbox}>{item.done ? "☑" : "□"}</Text>
            <Text style={styles.body}>{item.label}</Text>
          </Pressable>
          <TextInput style={styles.inlineInput} value={item.result} onChangeText={(result: string) => changeItem(item, { result })} placeholder="Result / notes (optional)" placeholderTextColor={colors.slate} />
        </View>
      ))}
      <View style={styles.row}>
        <Choice label="Scheduled" active={checkup.status === "scheduled"} onPress={() => change({ status: "scheduled" })} />
        <Choice label="Completed" active={checkup.status === "completed"} onPress={() => change({ status: "completed" })} />
        <Choice label="Missed" active={checkup.status === "missed"} onPress={() => change({ status: "missed" })} />
      </View>
      <Text style={styles.sectionTitle}>Custom visit reminder</Text>
      <Text style={styles.body}>Choose how many days before this visit to be reminded.</Text>
      <View style={styles.choiceWrap}>
        <Choice label="Default" active={checkup.reminderDaysBefore === undefined} onPress={() => change({ reminderDaysBefore: undefined })} />
        {[0, 1, 2, 3, 5].map((days) => (
          <Choice key={days} label={days === 0 ? "Same day" : days === 1 ? "1 day" : `${days} days`} active={checkup.reminderDaysBefore === days} onPress={() => change({ reminderDaysBefore: days })} />
        ))}
      </View>
      <Text style={styles.sectionTitle}>Attachments</Text>
      <Button label="Choose and upload file" onPress={onAddAttachment} />
      {checkup.attachmentUrls.map((url) => <Pressable key={url} onPress={() => onOpenAttachment(url)}><Text style={styles.link} numberOfLines={1}>Open attachment · {url.split("/").pop()?.replace(/^\d+-/, "")}</Text></Pressable>)}
      <Button label="Delete this visit" destructive onPress={onDelete} />
    </ScrollView>
  );
}

function AccountScreen({ isCloudPregnancy, onConnect }: { isCloudPregnancy: boolean; onConnect: (input: Credentials) => Promise<void> }) {
  const [credentials, setCredentials] = useState<Credentials>({ ...NO_CREDENTIALS, mode: isCloudPregnancy ? "signin" : "signup" });
  const [consent, setConsent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const submit = async () => {
    const problem = credentialProblem(credentials, consent);
    setError(problem);
    setMessage("");
    if (problem) return;
    setLoading(true);
    try {
      await onConnect(credentials);
    } catch (caught) {
      if (caught instanceof ConfirmEmailError) {
        setCredentials((current) => ({ ...current, mode: "signin" }));
        setMessage(caught.message);
      } else {
        setError(errorText(caught, "Your account could not be connected."));
      }
    } finally {
      setLoading(false);
    }
  };
  if (!supabase) return <View style={styles.page}><Text style={styles.body}>Accounts are not available in this build.</Text></View>;
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={styles.body}>{isCloudPregnancy
        ? "You have been signed out. Sign in again to keep this pregnancy in sync."
        : "Add an account to back up this pregnancy and share it with your partner. Everything already on this phone moves with it."}</Text>
      {!isCloudPregnancy && (
        <View style={styles.row}>
          <Choice label="Create account" active={credentials.mode === "signup"} onPress={() => setCredentials((current) => ({ ...current, mode: "signup" }))} />
          <Choice label="Sign in" active={credentials.mode === "signin"} onPress={() => setCredentials((current) => ({ ...current, mode: "signin" }))} />
        </View>
      )}
      <CredentialFields value={credentials} onChange={setCredentials} />
      {credentials.mode === "signin" && <ForgotPassword email={credentials.email} onMessage={setMessage} />}
      <ConsentRow checked={consent} onToggle={() => setConsent((value) => !value)} />
      <FormMessages error={error} message={message} />
      <Button label={loading ? "Please wait…" : credentials.mode === "signup" ? "Create account" : "Sign in"} onPress={() => void submit()} disabled={loading} />
    </ScrollView>
  );
}

interface Person { kind: "member" | "invite"; id: string; name: string; email: string; role: string }

function PartnerScreen({ pregnancyId, accountId, isOwner, onNeedAccount, onLeave }: {
  pregnancyId: string | null;
  accountId: string | null;
  isOwner: boolean;
  onNeedAccount: () => void;
  onLeave: () => void;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  const load = async () => {
    if (!supabase || !pregnancyId) return;
    const { data, error } = await supabase.rpc("pregnancy_people", { target_id: pregnancyId });
    if (error) throw error;
    setPeople(data ?? []);
  };
  useEffect(() => {
    void load().catch((error: unknown) => setMessage(errorText(error, "The list of people could not be loaded.")));
  }, [pregnancyId]);
  const send = async () => {
    setBusy(true);
    setMessage("");
    try {
      await callFunction("invite-partner", { email: email.trim(), pregnancy_id: pregnancyId });
      setMessage(`Invited ${email.trim()}. If they are new, they will get an email to choose a password. If they already use Tsins Agar, ask them to sign in and choose “Join my partner’s pregnancy”.`);
      setEmail("");
      await load();
    } catch (error) {
      setMessage(errorText(error, "The invitation could not be sent."));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (person: Person) => {
    if (!supabase || !pregnancyId) return;
    const confirmed = await confirm(
      person.kind === "invite" ? "Cancel this invitation?" : `Remove ${person.name || person.email}?`,
      person.kind === "invite" ? `${person.email} will no longer be able to join.` : "They will immediately lose access to this pregnancy.",
      person.kind === "invite" ? "Cancel invitation" : "Remove",
    );
    if (!confirmed) return;
    try {
      const { error } = person.kind === "invite"
        ? await supabase.from("pregnancy_invites").delete().eq("id", person.id)
        : await supabase.from("members").delete().match({ pregnancy_id: pregnancyId, user_id: person.id });
      if (error) throw error;
      await load();
    } catch (error) {
      setMessage(errorText(error, "That could not be changed. Please try again."));
    }
  };
  if (!pregnancyId) {
    return (
      <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Share one timeline</Text>
          <Text style={styles.body}>This pregnancy is saved only on this phone. To share it with your partner, add an account first. Nothing you have entered is lost.</Text>
        </View>
        <Button label="Add an account" onPress={onNeedAccount} />
      </ScrollView>
    );
  }
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={styles.sectionTitle}>People on this pregnancy</Text>
      {people === null && !message ? <Text style={styles.empty}>Loading…</Text> : null}
      {(people ?? []).map((person) => (
        <View key={`${person.kind}-${person.id}`} style={styles.listRow}>
          <View style={styles.flex}>
            <Text style={styles.body}>{person.name || person.email}{person.id === accountId ? " (you)" : ""}</Text>
            <Text style={styles.helper}>{person.kind === "invite" ? "Invited, not joined yet" : person.role === "owner" ? "Owner" : "Partner"}{person.name ? ` · ${person.email}` : ""}</Text>
          </View>
          {isOwner && person.id !== accountId && (
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void remove(person)}>
              <Text style={styles.removeText}>{person.kind === "invite" ? "Cancel" : "Remove"}</Text>
            </Pressable>
          )}
        </View>
      ))}
      {isOwner ? (
        <>
          <Text style={styles.sectionTitle}>Invite your partner</Text>
          <Text style={styles.body}>They will be able to see and change every visit, result, note and log. Check the email address carefully.</Text>
          <Field label="Partner's email" value={email} onChangeText={setEmail} placeholder="partner@example.com" keyboardType="email-address" />
          <Button label={busy ? "Sending…" : "Send invite"} onPress={() => void send()} disabled={busy || !email.includes("@")} />
        </>
      ) : <Button label="Leave this pregnancy" destructive onPress={onLeave} />}
      {message ? <Text accessibilityLiveRegion="polite" style={styles.helper}>{message}</Text> : null}
    </ScrollView>
  );
}

function LogHistory({ logs, onDelete }: { logs: LogEntry[]; onDelete: (entry: LogEntry) => void }) {
  const [limit, setLimit] = useState(20);
  return (
    <>
      <Text style={styles.sectionTitle}>Your entries</Text>
      {logs.length === 0 ? <Text style={styles.empty}>Saved entries appear here.</Text> : logs.slice(0, limit).map((entry) => (
        <View key={entry.id} style={styles.listRow}>
          <View style={styles.flex}>
            <Text style={styles.body}>{formatLog(entry)}</Text>
            <Text style={styles.helper}>{new Date(entry.loggedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${formatLog(entry)}`} hitSlop={8} onPress={() => onDelete(entry)}>
            <Text style={styles.removeText}>Delete</Text>
          </Pressable>
        </View>
      ))}
      {logs.length > limit && <Button label="Show more" onPress={() => setLimit((current) => current + 20)} />}
    </>
  );
}

function LogForm({ logs, onSave, onDelete }: { logs: LogEntry[]; onSave: (entry: LogEntry, urgent: boolean) => void; onDelete: (entry: LogEntry) => void }) {
  const [error, setError] = useState("");
  const [type, setType] = useState<LogType>("weight");
  const [value, setValue] = useState("");
  const [secondary, setSecondary] = useState("");
  const [selectedWarnings, setSelectedWarnings] = useState<string[]>([]);
  const options: { value: LogType; label: string }[] = [
    { value: "weight", label: "Weight" }, { value: "bp", label: "Blood pressure" },
    { value: "fundal_height", label: "Fundal height" }, { value: "symptom", label: "Symptom" },
    { value: "note", label: "Note" }, { value: "movement", label: "Movement" },
  ];
  const urgent = hasWarningSign(value, secondary, selectedWarnings) || (type === "bp" && isUrgentBloodPressure(value, secondary));
  const changeType = (next: LogType) => {
    // Symptoms picked for one entry type must not be saved under another.
    if (next !== type) {
      setSelectedWarnings([]);
      setSecondary("");
    }
    setError("");
    setType(next);
  };
  const save = () => {
    if (!value.trim() && !selectedWarnings.length) return;
    const limits = type === "weight" ? [25, 300] : type === "bp" ? [50, 300] : type === "fundal_height" ? [5, 60] : null;
    let saved = [selectedWarnings.join(", "), value.trim()].filter(Boolean).join(" — ");
    let savedSecondary = secondary.trim();
    if (limits) {
      const first = parseMeasurement(value, limits[0], limits[1]);
      const second = type === "bp" ? parseMeasurement(secondary, 20, 200) : null;
      if (first === null || (type === "bp" && second === null)) {
        setError(type === "bp" ? "Enter both blood pressure numbers, for example 120 and 80." : `Enter a number between ${limits[0]} and ${limits[1]}.`);
        return;
      }
      saved = String(first);
      savedSecondary = second === null ? "" : String(second);
    }
    setError("");
    const log: LogEntry = {
      id: createUuid(),
      type,
      value: saved,
      secondaryValue: savedSecondary || undefined,
      loggedAt: new Date().toISOString(),
    };
    onSave(log, urgent);
    setValue("");
    setSecondary("");
    setSelectedWarnings([]);
  };
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={styles.sectionTitle}>What would you like to log?</Text>
      <View style={styles.choiceWrap}>{options.map((option) => <Choice key={option.value} label={option.label} active={type === option.value} onPress={() => changeType(option.value)} />)}</View>
      {type === "symptom" ? (
        <>
          <Text style={styles.body}>Choose a symptom to record</Text>
          <View style={styles.choiceWrap}>{warningSigns.map((item) => (
            <Choice key={item} label={item} active={selectedWarnings.includes(item)} onPress={() => setSelectedWarnings((current) => current.includes(item) ? current.filter((value) => value !== item) : [...current, item])} />
          ))}</View>
          <Field label="Other symptom or note" value={value} onChangeText={setValue} placeholder="Describe what you want to record" multiline />
        </>
      ) : (
        <Field label={type === "weight" ? "Weight (kg)" : type === "bp" ? "Systolic (mmHg)" : type === "fundal_height" ? "Fundal height (cm)" : type === "movement" ? "Movement note" : "Note"} value={value} onChangeText={setValue} placeholder={type === "bp" ? "120" : "Enter value"} keyboardType={type === "weight" || type === "bp" || type === "fundal_height" ? "decimal-pad" : "default"} multiline={type === "note" || type === "movement"} />
      )}
      {type === "bp" && <Field label="Diastolic (mmHg)" value={secondary} onChangeText={setSecondary} placeholder="80" keyboardType="decimal-pad" />}
      {type === "movement" && (
        <Pressable style={styles.checkRow} onPress={() => setSelectedWarnings((current) => current.includes("Reduced fetal movement") ? [] : ["Reduced fetal movement"])}>
          <Text style={styles.checkbox}>{selectedWarnings.includes("Reduced fetal movement") ? "☑" : "□"}</Text>
          <Text style={styles.body}>I am recording reduced fetal movement</Text>
        </Pressable>
      )}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Button label="Save log entry" onPress={save} disabled={!value.trim() && selectedWarnings.length === 0} />
      {type === "bp" && Number(value) >= 140 || type === "bp" && Number(secondary) >= 90 ? <Text style={styles.warningText}>High reading flag: consider sharing this entry with your provider. This app does not interpret readings.</Text> : null}
      <LogHistory logs={logs} onDelete={onDelete} />
    </ScrollView>
  );
}

function Charts({ data, bmi, onBmiChange }: { data: AppData; bmi: number; onBmiChange: (value: number) => void }) {
  const weights = data.logs.filter((log) => log.type === "weight").slice().reverse();
  const pressures = data.logs.filter((log) => log.type === "bp");
  const fundal = data.logs.filter((log) => log.type === "fundal_height").slice().reverse();
  const band = bmi < 18.5 ? [12.5, 18] : bmi < 25 ? [11.5, 16] : bmi < 30 ? [7, 11.5] : [5, 9];
  const chartData = (entries: LogEntry[]) => entries.map((entry, index) => ({ value: Number(entry.value) || 0, label: `${index + 1}` }));
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.sectionTitle}>Weight over time</Text>
      <View style={styles.card}>
        {weights.length > 1 ? <LineChart data={chartData(weights)} width={280} height={180} color={colors.green} thickness={3} dataPointsColor={colors.green} /> : <Text style={styles.empty}>Log at least two weights to see a chart.</Text>}
        <Text style={styles.body}>Reference total pregnancy weight-gain band by pre-pregnancy BMI (kg)</Text>
        <View style={styles.bandChart}>
          <View style={[styles.bandSegment, { left: `${(band[0] / 20) * 100}%`, width: `${((band[1] - band[0]) / 20) * 100}%` }]} />
          <Text style={styles.bandScaleStart}>0</Text>
          <Text style={styles.bandScaleEnd}>20 kg</Text>
        </View>
        <Text style={styles.helper}>Band: {band[0]}–{band[1]} kg · change between first and latest logged weight: {weights.length > 1 ? `${(Number(weights[weights.length - 1].value) - Number(weights[0].value)).toFixed(1)} kg` : "not enough entries"}.</Text>
        <Text style={styles.helper}>Choose your pre-pregnancy BMI group:</Text>
        <View style={styles.choiceWrap}>
          <Choice label="Under 18.5" active={bmi < 18.5} onPress={() => onBmiChange(17)} />
          <Choice label="18.5–24.9" active={bmi >= 18.5 && bmi < 25} onPress={() => onBmiChange(22)} />
          <Choice label="25–29.9" active={bmi >= 25 && bmi < 30} onPress={() => onBmiChange(27)} />
          <Choice label="30+" active={bmi >= 30} onPress={() => onBmiChange(32)} />
        </View>
        <Text style={styles.helper}>Reference ranges only; not individualized guidance.</Text>
      </View>
      <Text style={styles.sectionTitle}>Blood pressure</Text>
      {pressures.length === 0 ? <Text style={styles.empty}>No blood pressure entries yet.</Text> : pressures.map((entry) => {
        const high = Number(entry.value) >= 140 || Number(entry.secondaryValue) >= 90;
        return <View style={styles.listRow} key={entry.id}><Text style={styles.body}>{new Date(entry.loggedAt).toLocaleDateString()} · {entry.value}/{entry.secondaryValue ?? "—"}</Text>{high && <Text style={styles.warningText}>High reading flag</Text>}</View>;
      })}
      <Text style={styles.sectionTitle}>Fundal height</Text>
      {fundal.length > 1 ? <LineChart data={chartData(fundal)} width={280} height={180} color={colors.orange} thickness={3} dataPointsColor={colors.orange} /> : <Text style={styles.empty}>Log at least two measurements to see a chart.</Text>}
    </ScrollView>
  );
}

function Triage({ clinicPhone, onBack }: { clinicPhone: string; onBack: () => void }) {
  const [failed, setFailed] = useState(false);
  const dial = (number: string) => {
    void ExpoLinking.openURL(`tel:${number.replace(/[^0-9+]/g, "")}`).catch(() => setFailed(true));
  };
  return (
    <ScrollView contentContainerStyle={styles.triage}>
      <Text style={styles.triageIcon}>!</Text>
      <Text style={styles.triageTitle}>Get medical care now</Text>
      <Text style={styles.triageText}>You recorded something that can be a warning sign in pregnancy. Call your clinic or go to the nearest emergency department now. This app cannot assess your symptoms.</Text>
      {clinicPhone ? <Button label={`Call my clinic · ${clinicPhone}`} destructive onPress={() => dial(clinicPhone)} /> : null}
      <Button label="Open the phone to call for help" destructive={!clinicPhone} onPress={() => dial("")} />
      {failed ? <Text style={styles.error}>The phone app could not be opened. Please dial from your phone.</Text> : null}
      <Pressable accessibilityRole="button" style={styles.triageDismiss} onPress={onBack}><Text style={styles.linkSmall}>I understand, go back</Text></Pressable>
      {!clinicPhone ? <Text style={styles.triageDisclaimer}>Add your clinic's number in Settings to call it from here.</Text> : null}
      <Text style={styles.triageDisclaimer}>Tracking only · Not medical advice</Text>
    </ScrollView>
  );
}

function ReminderScreen({ data, onChange, onEnable, onDisable }: { data: AppData; onChange: (value: AppData["reminders"]) => void; onEnable: () => void; onDisable: () => void }) {
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.sectionTitle}>Notification preferences</Text>
      <PreferenceRow label="Upcoming checkups" value={data.reminders.checkups} onValueChange={(checkups) => onChange({ ...data.reminders, checkups })} />
      <PreferenceRow label="Week milestones" value={data.reminders.milestones} onValueChange={(milestones) => onChange({ ...data.reminders, milestones })} />
      <Text style={styles.sectionTitle}>Custom reminder</Text>
      <Text style={styles.body}>Use the schedule's suggested offset or set one for every visit. A visit-specific setting takes precedence.</Text>
      <View style={styles.choiceWrap}>
        <Choice label="Guideline" active={data.reminders.customDays === null} onPress={() => onChange({ ...data.reminders, customDays: null })} />
        {[0, 1, 2, 3, 5].map((days) => <Choice key={days} label={`${days}d`} active={data.reminders.customDays === days} onPress={() => onChange({ ...data.reminders, customDays: days })} />)}
      </View>
      <View style={styles.card}><Text style={styles.cardTitle}>Frequency</Text><Text style={styles.body}>By default, no more than two reminders are scheduled for any pregnancy week. Each partner turns reminders on separately on their own phone.</Text></View>
      {data.reminders.enabled
        ? <><Text style={styles.helper}>Reminders are on for this phone and update when visits change.</Text><Button label="Turn off reminders" destructive onPress={onDisable} /></>
        : <Button label="Turn on reminders" onPress={onEnable} />}
    </ScrollView>
  );
}

function ExportScreen({ onExport }: { onExport: () => void }) {
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Pregnancy summary PDF</Text>
        <Text style={styles.body}>Export all visits, checklist results, notes, and logged measurements available to your account.</Text>
      </View>
      <Button label="Create PDF" onPress={onExport} />
      <Text style={styles.helper}>PDFs are generated on this device. Share them only with people you choose.</Text>
    </ScrollView>
  );
}

function Settings({ data, account, isShared, isOwner, onClinicPhone, onSignOut, onDelete, onNavigate, onUpdateDating }: {
  data: AppData;
  account: Account | null;
  isShared: boolean;
  isOwner: boolean;
  onClinicPhone: (value: string) => void;
  onSignOut: () => void;
  onDelete: () => void;
  onNavigate: (screen: ScreenName) => void;
  onUpdateDating: (dating: { gestationalWeeks: number; gestationalDays: number; assessedOn: string } | null) => Promise<void>;
}) {
  const pregnancy = data.pregnancy;
  const currentAge = pregnancy ? gestationalAgeFromDueDate(pregnancy.dueDate) : { weeks: 0, days: 0 };
  const [gestationalWeeks, setGestationalWeeks] = useState(String(pregnancy?.clinicianDating?.gestationalWeeks ?? currentAge.weeks));
  const [gestationalDays, setGestationalDays] = useState(String(pregnancy?.clinicianDating?.gestationalDays ?? currentAge.days));
  const [assessedOn, setAssessedOn] = useState(pregnancy?.clinicianDating?.assessedOn ?? formatDateValue(new Date()));
  const [datingError, setDatingError] = useState("");
  const [savingDating, setSavingDating] = useState(false);

  useEffect(() => {
    if (!pregnancy) return;
    const age = gestationalAgeFromDueDate(pregnancy.dueDate);
    setGestationalWeeks(String(pregnancy.clinicianDating?.gestationalWeeks ?? age.weeks));
    setGestationalDays(String(pregnancy.clinicianDating?.gestationalDays ?? age.days));
    setAssessedOn(pregnancy.clinicianDating?.assessedOn ?? formatDateValue(new Date()));
  }, [pregnancy?.id, pregnancy?.dueDate, pregnancy?.clinicianDating?.gestationalWeeks, pregnancy?.clinicianDating?.gestationalDays, pregnancy?.clinicianDating?.assessedOn]);

  const saveDating = async () => {
    const weeks = Number(gestationalWeeks);
    const days = Number(gestationalDays);
    if (!gestationalWeeks.trim() || !Number.isInteger(weeks) || weeks < 0 || weeks > 42) {
      setDatingError("Enter completed weeks from 0 to 42.");
      return;
    }
    if (!gestationalDays.trim() || !Number.isInteger(days) || days < 0 || days > 6) {
      setDatingError("Enter additional days from 0 to 6.");
      return;
    }
    if (!isValidDate(assessedOn) || assessedOn > formatDateValue(new Date())) {
      setDatingError("Enter a valid provider assessment date that is not in the future.");
      return;
    }
    setSavingDating(true);
    setDatingError("");
    try {
      await onUpdateDating({ gestationalWeeks: weeks, gestationalDays: days, assessedOn });
    } catch (error) {
      setDatingError(error instanceof Error ? error.message : "The confirmed dating could not be saved.");
    } finally {
      setSavingDating(false);
    }
  };

  const resetDating = async () => {
    setSavingDating(true);
    setDatingError("");
    try {
      await onUpdateDating(null);
    } catch (error) {
      setDatingError(error instanceof Error ? error.message : "The original estimate could not be restored.");
    } finally {
      setSavingDating(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.sectionTitle}>Clinic phone number</Text>
      <Text style={styles.body}>Shown on the urgent care screen so you can call straight away. It stays on this phone.</Text>
      <Field label="Phone number" value={data.clinicPhone ?? ""} onChangeText={onClinicPhone} placeholder="Your clinic or midwife" keyboardType="phone-pad" />
      {pregnancy && !isOwner && (
        <>
          <Text style={styles.sectionTitle}>Pregnancy dating</Text>
          <Text style={styles.body}>{currentAge.weeks} weeks, {currentAge.days} days · due {formatDateLabel(pregnancy.dueDate)}. Only the person who set up this pregnancy can change its dates.</Text>
        </>
      )}
      {pregnancy && isOwner && (
        <>
          <Text style={styles.sectionTitle}>Pregnancy dating</Text>
          <Text style={styles.body}>If your clinician or ultrasound gives a different gestational age, enter the completed weeks and extra days they confirmed.</Text>
          {pregnancy.clinicianDating && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Provider-confirmed age saved</Text>
              <Text style={styles.body}>{pregnancy.clinicianDating.gestationalWeeks} weeks, {pregnancy.clinicianDating.gestationalDays} days on {formatDateLabel(pregnancy.clinicianDating.assessedOn)}.</Text>
              <Text style={styles.helper}>Current tracking age advances from this confirmation date.</Text>
            </View>
          )}
          <View style={styles.row}>
            <View style={styles.flex}>
              <Field label="Completed weeks" value={gestationalWeeks} onChangeText={setGestationalWeeks} keyboardType="number-pad" maxLength={2} accessibilityLabel="Clinician-confirmed completed weeks" />
            </View>
            <View style={styles.flex}>
              <Field label="Extra days (0–6)" value={gestationalDays} onChangeText={setGestationalDays} keyboardType="number-pad" maxLength={1} accessibilityLabel="Clinician-confirmed extra days" />
            </View>
          </View>
          <View style={styles.field}>
            <DateField label="Date your clinician confirmed this age" value={isValidDate(assessedOn) ? dateFromValue(assessedOn) : null} fallback={daysFromToday(0)} minimum={daysFromToday(-300)} maximum={daysFromToday(0)} text={formatDateLabel(assessedOn) || "Choose a date"} onChange={(date) => setAssessedOn(formatDateValue(date))} />
          </View>
          <Text style={styles.helper}>The due date and week tracking will be recalculated from this confirmation. Existing appointments are not moved; review reminders after a dating change. Confirm dating with your care provider; this app does not interpret scans.</Text>
          {datingError ? <Text accessibilityRole="alert" style={styles.error}>{datingError}</Text> : null}
          <Button label={savingDating ? "Saving…" : "Save confirmed age"} onPress={() => void saveDating()} disabled={savingDating} />
          {pregnancy.clinicianDating && <Button label="Restore original estimate" onPress={() => void resetDating()} disabled={savingDating} />}
          <Text style={styles.helper}>Current tracking: {currentAge.weeks} weeks, {currentAge.days} days · {pregnancy.clinicianDating ? "Tracking due date" : "Estimated due date"}: {formatDateLabel(pregnancy.dueDate)}</Text>
        </>
      )}
      <Text style={styles.sectionTitle}>Privacy and account</Text>
      {account && isShared ? (
        <>
          <Text style={styles.body}>Signed in as {account.email}. This pregnancy is saved to your account.</Text>
          <Button label="Partner and sharing" onPress={() => onNavigate("invite")} />
          <Button label="Sign out" onPress={onSignOut} />
        </>
      ) : supabase ? (
        <>
          <Text style={styles.body}>{pregnancy && !pregnancy.id.startsWith("local-") ? "You are signed out. Changes stay on this phone until you sign in again." : "This pregnancy is saved only on this phone. If you lose it, the data cannot be recovered."}</Text>
          <Button label={pregnancy && !pregnancy.id.startsWith("local-") ? "Sign in again" : "Add an account"} onPress={() => onNavigate("account")} />
        </>
      ) : null}
      <Pressable accessibilityRole="link" style={styles.listRow} onPress={() => void ExpoLinking.openURL(PRIVACY_URL)}><Text style={styles.body}>Privacy policy</Text><Text style={styles.link}>›</Text></Pressable>
      <Button label="Reminder preferences" onPress={() => onNavigate("reminders")} />
      <Button label="Export PDF" onPress={() => onNavigate("export")} />
      <Text style={styles.sectionTitle}>Delete data</Text>
      <Text style={styles.body}>{account ? "This deletes your account, everything in a pregnancy you own, and the data on this phone." : "This deletes the pregnancy data on this phone."}</Text>
      <Button label="Delete my data" destructive onPress={onDelete} />
      {account && !isOwner ? <Text style={styles.helper}>You joined this pregnancy, so it stays with its owner. Your account and the log entries you added are deleted.</Text> : null}
    </ScrollView>
  );
}

function VisitCard({ checkup, onPress }: { checkup: Checkup; onPress: () => void }) {
  return (
    <Pressable style={styles.visitCard} onPress={onPress}>
      <View style={styles.visitDate}><Text style={styles.visitMonth}>{new Date(checkup.scheduledAt).toLocaleDateString(undefined, { month: "short" }).toUpperCase()}</Text><Text style={styles.visitDay}>{new Date(checkup.scheduledAt).getDate()}</Text></View>
      <View style={styles.flex}><Text style={styles.cardTitle}>{checkup.label}</Text><Text style={styles.helper}>{checkup.items.filter((item) => item.done).length}/{checkup.items.length} checklist items · {checkup.dateConfirmed || checkup.status !== "scheduled" ? checkup.status : "suggested date"}</Text></View>
      <Text style={styles.link}>›</Text>
    </Pressable>
  );
}

function Field(props: React.ComponentProps<typeof TextInput> & { label: string }) {
  const { label, ...inputProps } = props;
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput {...inputProps} style={[styles.input, inputProps.multiline && styles.multiline, inputProps.style]} placeholderTextColor={colors.slate} autoCapitalize={inputProps.keyboardType === "email-address" ? "none" : inputProps.autoCapitalize} />
    </View>
  );
}

function Button({ label, onPress, disabled, small, destructive }: { label: string; onPress: () => void; disabled?: boolean; small?: boolean; destructive?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, small && styles.smallButton, destructive && styles.destructive, disabled && styles.disabled, pressed && !disabled && styles.buttonPressed]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Choice({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.choice, active && styles.choiceActive, pressed && styles.controlPressed]}
    >
      <Text style={[styles.choiceText, active && styles.choiceTextActive]}>{label}</Text>
    </Pressable>
  );
}

function ToolButton({ label, onPress }: { label: string; onPress: () => void }) {
  return <Pressable style={styles.toolButton} onPress={onPress}><Text style={styles.toolText}>{label}</Text><Text style={styles.link}>›</Text></Pressable>;
}

function PreferenceRow({ label, value, onValueChange }: { label: string; value: boolean; onValueChange: (value: boolean) => void }) {
  return <View style={styles.listRow}><Text style={styles.body}>{label}</Text><Switch value={value} onValueChange={onValueChange} trackColor={{ true: colors.green }} /></View>;
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function formatDateValue(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDateLabel(value: string): string {
  if (!isValidDate(value)) return "";
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function dateFromValue(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

function daysFromToday(days: number): Date {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return date;
}

function formatVisitDate(visit: Checkup): string {
  const date = new Date(visit.scheduledAt);
  const day = date.toLocaleDateString(undefined, { weekday: "short", month: "long", day: "numeric", year: "numeric" });
  return visit.dateConfirmed
    ? `${day}, ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
    : `${day} (suggested)`;
}

function formatLog(entry: LogEntry): string {
  switch (entry.type) {
    case "weight": return `Weight: ${entry.value} kg`;
    case "bp": return `Blood pressure: ${entry.value}/${entry.secondaryValue ?? "—"}`;
    case "fundal_height": return `Fundal height: ${entry.value} cm`;
    case "symptom": return `Symptom: ${entry.value}`;
    case "movement": return `Movement: ${entry.value}`;
    default: return `Note: ${entry.value}`;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character] ?? character);
}

const colors = {
  green: "#206453",
  greenDark: "#144A3D",
  mint: "#E8F3EF",
  cream: "#FBF9F4",
  ink: "#233630",
  slate: "#73817B",
  line: "#E1E9E4",
  orange: "#B45B2C",
  warning: "#A53630",
  white: "#FFFFFF",
};

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  safeTriage: { backgroundColor: "#FFF6F4" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 22, paddingTop: 10, paddingBottom: 14 },
  brandLockup: { flexDirection: "row", alignItems: "center", gap: 9 },
  connection: { flexDirection: "row", alignItems: "center", gap: 6 },
  connectionText: { color: colors.slate, fontSize: 11 },
  brand: { color: colors.green, fontSize: 10, fontWeight: "800", letterSpacing: 2 },
  headerTitle: { color: colors.ink, fontSize: 23, fontWeight: "700", marginTop: 3 },
  statusDot: { width: 9, height: 9, borderRadius: 5, marginRight: 5 },
  content: { flex: 1 },
  page: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 26 },
  onboarding: { paddingHorizontal: 22, paddingTop: 20, paddingBottom: 32 },
  onboardingHero: { marginBottom: 12 },
  brandMark: { width: 54, height: 54, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.mint, marginBottom: 18 },
  heroEyebrow: { fontSize: 10, letterSpacing: 1.7, color: colors.green, fontWeight: "800" },
  heroTitle: { fontSize: 32, lineHeight: 38, fontWeight: "800", color: colors.greenDark, marginTop: 8 },
  muted: { color: colors.slate, fontSize: 15, lineHeight: 23, marginTop: 8, marginBottom: 14 },
  onboardingHeading: { marginTop: 12, marginBottom: 8 },
  stepLabel: { color: colors.green, fontSize: 10, fontWeight: "800", letterSpacing: 1.4 },
  sectionTitle: { color: colors.ink, fontWeight: "700", fontSize: 18, marginTop: 19, marginBottom: 10 },
  dateCard: { backgroundColor: colors.white, borderColor: colors.line, borderWidth: 1, borderRadius: 20, padding: 16, marginTop: 8 },
  dateModeRow: { flexDirection: "row", backgroundColor: colors.cream, borderRadius: 16, padding: 4, gap: 6, marginTop: 12, marginBottom: 16 },
  dateModeButton: { flex: 1, minHeight: 66, justifyContent: "center", paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12, borderWidth: 1, borderColor: "transparent" },
  dateModeButtonActive: { backgroundColor: colors.white, borderColor: colors.line, shadowColor: "#173D31", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 5, elevation: 2 },
  dateModeTitle: { color: colors.slate, fontSize: 14, fontWeight: "700" },
  dateModeTitleActive: { color: colors.greenDark },
  dateModeCaption: { color: colors.slate, fontSize: 10, lineHeight: 14, marginTop: 3 },
  datePickerButton: { minHeight: 72, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: "#F9FBF9", borderWidth: 1, borderColor: colors.line, borderRadius: 16 },
  dateIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 13, backgroundColor: colors.mint },
  dateIconText: { color: colors.green, fontSize: 22, fontWeight: "700" },
  datePickerCaption: { color: colors.slate, fontSize: 11, fontWeight: "600" },
  datePickerValue: { color: colors.ink, fontSize: 15, fontWeight: "700", marginTop: 4 },
  datePickerArrow: { color: colors.green, fontSize: 25, fontWeight: "600", paddingHorizontal: 4 },
  timelinePreview: { flexDirection: "row", alignItems: "center", backgroundColor: colors.mint, borderRadius: 18, padding: 14, marginTop: 14, gap: 12 },
  timelineWeekBadge: { backgroundColor: colors.green, borderRadius: 14, paddingHorizontal: 13, paddingVertical: 10 },
  timelineWeekLabel: { color: "#C9E4D9", fontSize: 9, letterSpacing: 1, fontWeight: "700" },
  timelineWeekValue: { color: colors.white, fontSize: 17, fontWeight: "800", marginTop: 3 },
  timelineDueDate: { flex: 1 },
  timelineDueDateLabel: { color: colors.green, fontSize: 9, letterSpacing: 0.8, fontWeight: "800" },
  timelineDueDateValue: { color: colors.ink, fontSize: 13, fontWeight: "700", marginTop: 5 },
  disclaimerCard: { backgroundColor: "#F5F5F1", borderRadius: 16, padding: 15, marginTop: 20 },
  disclaimerTitle: { color: colors.ink, fontSize: 13, fontWeight: "700", marginBottom: 5 },
  helperCenter: { color: colors.slate, fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 8 },
  dateModalBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(20, 40, 32, 0.42)" },
  dateModalSheet: { backgroundColor: colors.white, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 28 },
  dateModalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  dateModalTitle: { color: colors.ink, fontSize: 19, fontWeight: "700", marginTop: 5 },
  dateModalClose: { color: colors.slate, fontSize: 30, lineHeight: 32, paddingHorizontal: 5 },
  dateModalActions: { flexDirection: "row", gap: 10, marginTop: 8 },
  dateModalCancel: { flex: 1, minHeight: 48, borderRadius: 13, backgroundColor: colors.cream, alignItems: "center", justifyContent: "center" },
  dateModalCancelText: { color: colors.ink, fontSize: 14, fontWeight: "700" },
  dateModalConfirm: { flex: 1, minHeight: 48, borderRadius: 13, backgroundColor: colors.green, alignItems: "center", justifyContent: "center" },
  dateModalConfirmText: { color: colors.white, fontSize: 14, fontWeight: "700" },
  field: { marginTop: 12 },
  fieldLabel: { color: colors.ink, fontSize: 13, fontWeight: "600", marginBottom: 7 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 13, color: colors.ink, fontSize: 15, minHeight: 52 },
  multiline: { minHeight: 90, textAlignVertical: "top" },
  inlineInput: { borderBottomWidth: 1, borderColor: colors.line, paddingVertical: 8, paddingHorizontal: 6, color: colors.ink, fontSize: 14, marginLeft: 26 },
  helper: { color: colors.slate, fontSize: 12, lineHeight: 18, marginTop: 7 },
  body: { color: colors.ink, fontSize: 14, lineHeight: 21 },
  card: { backgroundColor: colors.white, borderColor: colors.line, borderWidth: 1, borderRadius: 18, padding: 16, marginTop: 12 },
  cardTitle: { color: colors.ink, fontSize: 15, fontWeight: "700", marginBottom: 4 },
  button: { minHeight: 52, borderRadius: 14, backgroundColor: colors.green, justifyContent: "center", alignItems: "center", paddingHorizontal: 18, marginTop: 16 },
  buttonPressed: { opacity: 0.88, transform: [{ scale: 0.99 }] },
  controlPressed: { opacity: 0.82 },
  smallButton: { minHeight: 44, marginTop: 0 },
  destructive: { backgroundColor: colors.warning },
  disabled: { opacity: 0.5 },
  buttonText: { color: colors.white, fontSize: 15, fontWeight: "700" },
  row: { flexDirection: "row", gap: 8, alignItems: "center", marginTop: 12 },
  flex: { flex: 1 },
  choiceWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 9 },
  choice: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14, backgroundColor: colors.white, borderColor: colors.line, borderWidth: 1, alignSelf: "flex-start" },
  choiceActive: { backgroundColor: colors.mint, borderColor: colors.green },
  choiceText: { fontSize: 12, color: colors.slate, fontWeight: "600" },
  choiceTextActive: { color: colors.greenDark },
  checkRow: { flexDirection: "row", alignItems: "center", marginTop: 15, gap: 9 },
  checkbox: { color: colors.green, fontSize: 20 },
  error: { marginTop: 12, color: colors.warning, fontSize: 13 },
  notice: { backgroundColor: colors.mint, marginHorizontal: 16, padding: 11, borderRadius: 10 },
  noticeText: { color: colors.greenDark, fontSize: 13 },
  weekCard: { backgroundColor: colors.green, borderRadius: 20, padding: 22, marginTop: 5 },
  weekEyebrow: { color: "#C9E4D9", fontSize: 11, letterSpacing: 1.8, fontWeight: "700" },
  weekNumber: { color: colors.white, fontSize: 36, fontWeight: "800", marginTop: 8 },
  weekSub: { color: "#E3F1EB", fontSize: 15, marginTop: 2 },
  empty: { color: colors.slate, fontSize: 14, paddingVertical: 12 },
  visitCard: { flexDirection: "row", alignItems: "center", backgroundColor: colors.white, borderRadius: 14, borderWidth: 1, borderColor: colors.line, padding: 12, marginTop: 8, gap: 12 },
  visitDate: { backgroundColor: colors.mint, borderRadius: 10, width: 48, height: 52, alignItems: "center", justifyContent: "center" },
  visitMonth: { color: colors.green, fontSize: 10, fontWeight: "800" },
  visitDay: { color: colors.greenDark, fontSize: 20, fontWeight: "800" },
  link: { color: colors.green, fontSize: 18, fontWeight: "700" },
  milestones: { gap: 7, paddingVertical: 6 },
  milestone: { width: 44, height: 50, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, borderRadius: 10, justifyContent: "center", alignItems: "center" },
  milestoneCurrent: { backgroundColor: colors.green, borderColor: colors.green },
  milestoneWeek: { color: colors.ink, fontSize: 12, fontWeight: "700" },
  milestoneDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: colors.orange, marginTop: 4 },
  whiteText: { color: colors.white },
  toolGrid: { flexDirection: "row", flexWrap: "wrap", gap: 9 },
  toolButton: { width: "48%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 14, borderRadius: 12, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line },
  toolText: { fontSize: 13, color: colors.ink, fontWeight: "600" },
  bandChart: { height: 20, backgroundColor: "#EEF1EE", borderRadius: 8, marginTop: 14, marginBottom: 8, position: "relative" },
  bandSegment: { position: "absolute", top: 0, bottom: 0, backgroundColor: "#8BC3A8", borderRadius: 8 },
  bandScaleStart: { position: "absolute", top: 22, left: 0, color: colors.slate, fontSize: 10 },
  bandScaleEnd: { position: "absolute", top: 22, right: 0, color: colors.slate, fontSize: 10 },
  checkItem: { backgroundColor: colors.white, borderRadius: 12, paddingHorizontal: 12, paddingTop: 11, paddingBottom: 3, marginTop: 8, borderWidth: 1, borderColor: colors.line },
  checkItemTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  warningText: { color: colors.warning, fontSize: 12, fontWeight: "700", marginTop: 7 },
  listRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 13, borderBottomWidth: 1, borderColor: colors.line },
  linkSmall: { color: colors.green, fontSize: 14, fontWeight: "700", paddingVertical: 10 },
  removeText: { color: colors.warning, fontSize: 13, fontWeight: "700", paddingVertical: 8, paddingLeft: 12 },
  triageDismiss: { alignItems: "center", marginTop: 14 },
  triage: { flexGrow: 1, justifyContent: "center", backgroundColor: "#FFF6F4", padding: 28 },
  triageIcon: { color: colors.warning, fontSize: 58, fontWeight: "800", alignSelf: "center", borderWidth: 3, borderColor: colors.warning, width: 88, height: 88, borderRadius: 44, textAlign: "center", textAlignVertical: "center", overflow: "hidden" },
  triageTitle: { color: colors.warning, fontSize: 28, textAlign: "center", lineHeight: 36, fontWeight: "800", marginTop: 25 },
  triageText: { color: colors.ink, fontSize: 16, textAlign: "center", lineHeight: 25, marginTop: 18 },
  triageDisclaimer: { color: colors.slate, textAlign: "center", marginTop: 26, fontSize: 12 },
  bottomBar: { flexDirection: "row", borderTopWidth: 1, borderColor: colors.line, backgroundColor: colors.white, paddingTop: 8, paddingBottom: 4 },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 3 },
  tabIcon: { color: colors.slate, fontSize: 21 },
  tabLabel: { color: colors.slate, fontSize: 10, marginTop: 1 },
  tabActive: { color: colors.green, fontWeight: "800" },
  disclaimer: { textAlign: "center", paddingVertical: 7, backgroundColor: colors.cream, color: colors.slate, fontSize: 10 },
});
