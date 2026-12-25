import React, { useEffect, useMemo, useState } from "react";
import "react-native-url-polyfill/auto";
import {
  AppState,
  AppStateStatus,
  Alert,
  Pressable,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import NetInfo from "@react-native-community/netinfo";
import * as DocumentPicker from "expo-document-picker";
import * as ExpoLinking from "expo-linking";
import { StatusBar } from "expo-status-bar";
import * as Notifications from "expo-notifications";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import * as Sentry from "@sentry/react-native";
import { LineChart } from "react-native-gifted-charts";
import { AppData, Checkup, CheckupItem, EMPTY_DATA, LogEntry, LogType, ScreenName } from "./src/types";
import { buildSchedule, dueDateFromLmp, gestationalWeek } from "./src/lib/dates";
import { hasWarningSign } from "./src/lib/safety";
import { clearCache, clearCloudConsent, hasCloudConsent, readCache, saveCloudConsent, writeCache } from "./src/lib/cache";
import { fetchPregnancyData, flushQueue, queueCloudWrite } from "./src/lib/sync";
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
];
const guidelineSet = process.env.EXPO_PUBLIC_GUIDELINE_SET || "ethiopia";
const tabs: { key: ScreenName; label: string; icon: string }[] = [
  { key: "timeline", label: "Timeline", icon: "⌂" },
  { key: "checkup", label: "Visits", icon: "▣" },
  { key: "logs", label: "Logs", icon: "＋" },
  { key: "settings", label: "Settings", icon: "⚙" },
];

export default function App() {
  const [data, setData] = useState<AppData>(EMPTY_DATA);
  const [screen, setScreen] = useState<ScreenName>("onboarding");
  const [selectedCheckup, setSelectedCheckup] = useState<string | null>(null);
  const [triageReturn, setTriageReturn] = useState<ScreenName>("logs");
  const [notice, setNotice] = useState("");
  const [online, setOnline] = useState(true);
  const [hydrated, setHydrated] = useState(false);
  const [cloudConsent, setCloudConsent] = useState(false);

  useEffect(() => {
    let active = true;
    readCache()
      .then(async (cached) => {
        if (!active) return;
        setData(cached);
        setHydrated(true);
        if (cached.pregnancy) setScreen("timeline");
        if (supabase) {
          const { data: { session } } = await supabase.auth.getSession();
          if (session) {
            const consentGiven = await hasCloudConsent(session.user.id);
            setCloudConsent(consentGiven);
            if (consentGiven) {
            try {
              let pregnancyId = cached.pregnancy?.id;
              if (!pregnancyId || pregnancyId.startsWith("local-")) {
                const { data: membership, error } = await supabase.from("members")
                  .select("pregnancy_id").eq("user_id", session.user.id).limit(1).maybeSingle();
                if (error) throw error;
                pregnancyId = membership?.pregnancy_id;
              }
              if (pregnancyId) {
                const cloudData = await fetchPregnancyData(pregnancyId);
                if (active) {
                  setData((current) => ({ ...current, ...cloudData }));
                  setScreen("timeline");
                }
              }
            } catch (error) {
              Sentry.captureException(error);
              if (active) setNotice("Cloud sync is unavailable. Your saved device data is still available.");
            }
            }
          }
        }
      })
      .catch((error: unknown) => {
        Sentry.captureException(error);
        setHydrated(true);
      });
    const client = supabase;
    const subscription = client?.auth.onAuthStateChange(() => {
      setTimeout(() => {
        void (async () => {
          if (!client) return;
          const { data: { session } } = await client.auth.getSession();
          if (!session) return;
          const consentGiven = await hasCloudConsent(session.user.id);
          setCloudConsent(consentGiven);
          if (!consentGiven) return;
          try {
            await flushQueue();
          } catch (error) {
            Sentry.captureException(error);
            setNotice("Some changes could not sync yet. They remain saved on this device.");
          }
          const { error: inviteError } = await client.functions.invoke("accept-partner-invite");
          if (inviteError) throw inviteError;
          const { data: membership, error } = await client.from("members")
            .select("pregnancy_id").eq("user_id", session.user.id).limit(1).maybeSingle();
          if (error) throw error;
          if (membership) {
            const cloudData = await fetchPregnancyData(membership.pregnancy_id);
            setData((current) => ({ ...current, ...cloudData }));
            setScreen("timeline");
          }
        })().catch((error: unknown) => {
          Sentry.captureException(error);
          setNotice("Cloud account could not be loaded. Please try again.");
        });
      }, 0);
    });
    const networkSubscription = NetInfo.addEventListener((state) => {
      const connected = state.isConnected === true;
      setOnline(connected);
      if (connected && supabase) {
        void supabase.auth.getSession().then(async ({ data: { session } }) => {
          if (session && await hasCloudConsent(session.user.id)) await flushQueue();
        }).catch((error: unknown) => {
          Sentry.captureException(error);
          setNotice("Some changes could not sync yet. They remain saved on this device.");
        });
      }
    });
    const handleUrl = (url: string) => {
      if (!supabase || (!url.includes("auth/callback") && !url.includes("invite"))) return;
      const query = url.split("?")[1]?.split("#")[0] ?? "";
      const hash = url.split("#")[1] ?? "";
      const params = new URLSearchParams(query);
      const hashParams = new URLSearchParams(hash);
      const code = params.get("code");
      const accessToken = hashParams.get("access_token");
      const refreshToken = hashParams.get("refresh_token");
      if (code) void supabase.auth.exchangeCodeForSession(code);
      else if (accessToken && refreshToken) void supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    };
    const urlSubscription = ExpoLinking.addEventListener("url", ({ url }) => handleUrl(url));
    void ExpoLinking.getInitialURL().then((url) => { if (url) handleUrl(url); })
      .catch((error: unknown) => Sentry.captureException(error));
    if (client) {
      const appStateSubscription = AppState.addEventListener("change", (state: AppStateStatus) => {
        if (state === "active") void client.auth.startAutoRefresh();
        else void client.auth.stopAutoRefresh();
      });
      if (AppState.currentState === "active") void client.auth.startAutoRefresh();
      return () => {
        active = false;
        subscription?.data.subscription.unsubscribe();
        networkSubscription();
        urlSubscription.remove();
        appStateSubscription.remove();
      };
    }
    return () => {
      active = false;
      subscription?.data.subscription.unsubscribe();
      networkSubscription();
      urlSubscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    void writeCache(data).catch((error: unknown) => Sentry.captureException(error));
  }, [data, hydrated]);

  useEffect(() => {
    const client = supabase;
    const pregnancyId = data.pregnancy?.id;
    if (!client || !cloudConsent || !data.pregnancy?.consented || !pregnancyId || pregnancyId.startsWith("local-")) return;
    const refresh = () => {
      void fetchPregnancyData(pregnancyId).then((remote) => {
        setData((current) => ({ ...current, ...remote }));
      }).catch((error: unknown) => {
        Sentry.captureException(error);
        setNotice("Shared updates could not be refreshed yet.");
      });
    };
    const channel = client.channel(`pregnancy-${pregnancyId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "checkups", filter: `pregnancy_id=eq.${pregnancyId}` }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "checkup_items" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "attachments" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "log_entries", filter: `pregnancy_id=eq.${pregnancyId}` }, refresh)
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setNotice("Live updates are unavailable. Saved data will refresh on reconnect.");
        }
      });
    return () => {
      void client.removeChannel(channel);
    };
  }, [data.pregnancy?.id, data.pregnancy?.consented, cloudConsent]);

  const activeCheckup = useMemo(
    () => data.checkups.find((checkup) => checkup.id === selectedCheckup) ?? null,
    [data.checkups, selectedCheckup],
  );
  const currentWeek = data.pregnancy ? gestationalWeek(data.pregnancy.dueDate) : 1;
  const navigate = (next: ScreenName) => {
    setNotice("");
    setScreen(next);
  };
  const updateCheckup = (updated: Checkup) => {
    setData((current) => ({
      ...current,
      checkups: current.checkups.map((item) => item.id === updated.id ? updated : item),
    }));
    const client = supabase;
    if (!client || !cloudConsent || !data.pregnancy?.consented || data.pregnancy.id.startsWith("local-")) return;
    void queueCloudWrite({
      table: "checkups",
      operation: "upsert",
      payload: {
        id: updated.id,
        pregnancy_id: data.pregnancy?.id,
        scheduled_at: updated.scheduledAt,
        label: updated.label,
        location: updated.location,
        clinician: updated.clinician,
        notes: updated.notes,
        results_json: updated.results,
        status: updated.status,
      },
    }).catch((error: unknown) => {
      Sentry.captureException(error);
      setNotice("Visit saved on this device. Cloud sync will retry.");
    });
    updated.items.forEach((item) => {
      void queueCloudWrite({
        table: "checkup_items",
        operation: "upsert",
        onConflict: "checkup_id,item_key",
        payload: {
          checkup_id: updated.id,
          item_key: item.id,
          label: item.label,
          done: item.done,
          result_text: item.result,
        },
      }).catch((error: unknown) => {
        Sentry.captureException(error);
        setNotice("Visit checklist saved locally; cloud sync will retry.");
      });
    });
    const previousReminderDays = data.checkups.find((item) => item.id === updated.id)?.reminderDaysBefore;
    if (previousReminderDays !== updated.reminderDaysBefore) {
      const daysBefore = updated.reminderDaysBefore;
      void client.auth.getSession().then(({ data: { session } }) => {
        if (!session) return;
        const key = {
          pregnancy_id: data.pregnancy?.id,
          user_id: session.user.id,
          milestone_key: updated.id,
        };
        if (daysBefore === undefined) {
          return queueCloudWrite({ table: "reminders", operation: "delete", payload: key });
        }
        const fireAt = new Date(updated.scheduledAt);
        fireAt.setDate(fireAt.getDate() - daysBefore);
        return queueCloudWrite({
          table: "reminders",
          operation: "upsert",
          onConflict: "pregnancy_id,user_id,milestone_key",
          payload: {
            ...key,
            fire_at: fireAt.toISOString(),
          },
        });
      }).catch((error: unknown) => {
        Sentry.captureException(error);
        setNotice("Visit checklist saved locally; cloud sync will retry.");
      });
    }
  };
  const saveLog = (entry: LogEntry, urgent: boolean) => {
    setData((current) => ({ ...current, logs: [entry, ...current.logs] }));
    if (supabase && cloudConsent && data.pregnancy?.consented && !data.pregnancy.id.startsWith("local-")) {
      void supabase.auth.getSession().then(({ data: { session } }) => {
        if (!session) return;
        return queueCloudWrite({
          table: "log_entries",
          operation: "upsert",
          payload: {
            id: entry.id,
            pregnancy_id: data.pregnancy?.id,
            user_id: session.user.id,
            type: entry.type,
            value_json: { value: entry.value, secondaryValue: entry.secondaryValue },
            logged_at: entry.loggedAt,
          },
        });
      }).catch((error: unknown) => {
        Sentry.captureException(error);
        setNotice("Log saved locally; cloud sync will retry.");
      });
    }
    if (urgent) {
      setTriageReturn("logs");
      setScreen("triage");
    } else {
      setNotice("Saved to your pregnancy log.");
    }
  };

  const startOAuth = async (provider: "apple" | "google") => {
    if (!supabase) return;
    const redirectTo = ExpoLinking.createURL("auth/callback");
    const { data: result, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo, skipBrowserRedirect: true },
    });
    if (error) throw error;
    if (!result.url) throw new Error("The sign-in provider did not return an authorization link.");
    await ExpoLinking.openURL(result.url);
  };

  const signInForJoin = async (email: string, password: string): Promise<void> => {
    if (!supabase) throw new Error("Cloud sync is not configured.");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  };

  const createPregnancy = async (input: {
    dueDate: string;
    lmpDate: string;
    name: string;
    email: string;
    password: string;
    authMode: "signup" | "signin";
    consent: boolean;
  }) => {
    const dueDate = isValidDate(input.dueDate) ? input.dueDate : dueDateFromLmp(input.lmpDate);
    const generated = guidelineSet === "ethiopia" ? buildSchedule(dueDate) : [];
    const localPregnancy = {
      id: `local-${Date.now()}`,
      dueDate,
      lmpDate: input.lmpDate,
      guidelineSet,
      consented: input.consent,
    };
    if (input.consent && supabase) {
      let { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        const authResult = input.authMode === "signup"
          ? await supabase.auth.signUp({
            email: input.email,
            password: input.password,
            options: {
              data: { name: input.name },
              emailRedirectTo: ExpoLinking.createURL("auth/callback"),
            },
          })
          : await supabase.auth.signInWithPassword({ email: input.email, password: input.password });
        if (authResult.error) throw authResult.error;
        session = authResult.data.session;
      }
      if (!session) {
        throw new Error("Check your email to confirm your account, then sign in to finish setup.");
      }
      await saveCloudConsent(session.user.id);
      setCloudConsent(true);
      const { data: created, error } = await supabase.from("pregnancies")
        .insert({
          owner_user_id: session.user.id,
          due_date: dueDate,
          lmp_date: input.lmpDate || null,
          guideline_set: guidelineSet,
        })
        .select("id")
        .single();
      if (error) throw error;
      const remote = await fetchPregnancyData(created.id);
      setData({
        ...EMPTY_DATA,
        ...remote,
        pregnancy: remote.pregnancy ?? { ...localPregnancy, id: created.id, dueDate, ownerUserId: session.user.id },
        reminders: EMPTY_DATA.reminders,
        prePregnancyBmi: EMPTY_DATA.prePregnancyBmi,
      });
    } else {
      setData({ ...EMPTY_DATA, pregnancy: localPregnancy, checkups: generated });
    }
    setScreen("timeline");
  };

  const addAttachment = async (checkup: Checkup) => {
    if (!supabase || !cloudConsent || !data.pregnancy?.consented || data.pregnancy.id.startsWith("local-")) {
      Alert.alert("Cloud storage unavailable", "Sign in and enable cloud sync to upload an attachment.");
      return;
    }
    const selection = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (selection.canceled) return;
    const asset = selection.assets[0];
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error("Sign in again before uploading files.");
    const objectPath = `${data.pregnancy.id}/${checkup.id}/${Date.now()}-${asset.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const file = await fetch(asset.uri).then((response) => response.blob());
    const { error: uploadError } = await supabase.storage.from("checkup-attachments")
      .upload(objectPath, file, { contentType: asset.mimeType ?? "application/octet-stream", upsert: false });
    if (uploadError) throw uploadError;
    const { error: recordError } = await supabase.from("attachments")
      .upsert({ checkup_id: checkup.id, file_url: objectPath, type: asset.mimeType ?? "file" }, { onConflict: "checkup_id,file_url" });
    if (recordError) {
      const { error: cleanupError } = await supabase.storage.from("checkup-attachments").remove([objectPath]);
      if (cleanupError) Sentry.captureException(cleanupError);
      throw recordError;
    }
    updateCheckup({ ...checkup, attachmentUrls: [...checkup.attachmentUrls, objectPath] });
  };

  const openAttachment = async (path: string) => {
    if (!supabase || !cloudConsent) throw new Error("Accept cloud sharing consent before opening files.");
    const { data: signedFile, error } = await supabase.storage
      .from("checkup-attachments")
      .createSignedUrl(path, 60 * 60);
    if (error) throw error;
    await ExpoLinking.openURL(signedFile.signedUrl);
  };

  const joinSharedPregnancy = async () => {
    if (!supabase) throw new Error("Cloud sync is not configured.");
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error("Sign in before joining a shared pregnancy.");
    await saveCloudConsent(session.user.id);
    setCloudConsent(true);
    const { error: inviteError } = await supabase.functions.invoke("accept-partner-invite");
    if (inviteError) throw inviteError;
    const { data: membership, error } = await supabase.from("members")
      .select("pregnancy_id").eq("user_id", session.user.id).limit(1).maybeSingle();
    if (error) throw error;
    if (!membership) throw new Error("No shared pregnancy is linked to this account yet. Ask the owner to send an invite.");
    const sharedData = await fetchPregnancyData(membership.pregnancy_id);
    setData({
      ...EMPTY_DATA,
      ...sharedData,
      reminders: EMPTY_DATA.reminders,
      prePregnancyBmi: EMPTY_DATA.prePregnancyBmi,
    });
    setScreen("timeline");
  };

  const scheduleReminders = async () => {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "Pregnancy reminders",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    const permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted) {
      setNotice("Enable notifications in device settings to receive reminders.");
      return;
    }
    await Notifications.cancelAllScheduledNotificationsAsync();
    const upcoming = data.reminders.checkups ? data.checkups
      .filter((visit) => visit.status === "scheduled" && new Date(visit.scheduledAt) > new Date())
      : [];
    const candidates: { fireAt: Date; title: string; body: string; week: number; visit?: Checkup }[] = upcoming.map((visit) => {
      const fireAt = new Date(visit.scheduledAt);
      const daysBefore = visit.reminderDaysBefore ?? data.reminders.customDays ?? visit.guidelineReminderDaysBefore;
      fireAt.setDate(fireAt.getDate() - Math.max(0, daysBefore));
      return {
        fireAt,
        title: "Tsins Agar reminder",
        body: `Upcoming: ${visit.label}`,
        week: data.pregnancy ? gestationalWeek(data.pregnancy.dueDate, new Date(visit.scheduledAt)) : 1,
        visit,
      };
    });
    if (data.reminders.milestones && data.pregnancy) {
      const nextWeekDate = new Date(`${data.pregnancy.dueDate}T12:00:00`);
      nextWeekDate.setDate(nextWeekDate.getDate() - (41 - Math.min(41, currentWeek + 1)) * 7);
      nextWeekDate.setDate(nextWeekDate.getDate() - 1);
      if (nextWeekDate > new Date()) candidates.push({
        fireAt: nextWeekDate,
        title: "Tsins Agar weekly milestone",
        body: `Week ${Math.min(41, currentWeek + 1)} begins tomorrow.`,
        week: Math.min(41, currentWeek + 1),
      });
    }
    candidates.sort((a, b) => a.fireAt.getTime() - b.fireAt.getTime());
    const weekCounts = new Map<number, number>();
    const scheduled = candidates.filter((candidate) => {
      if (candidate.fireAt <= new Date()) return false;
      const count = weekCounts.get(candidate.week) ?? 0;
      if (count >= 2) return false;
      weekCounts.set(candidate.week, count + 1);
      return true;
    });
    for (const candidate of scheduled) {
      await Notifications.scheduleNotificationAsync({
        content: { title: candidate.title, body: candidate.body },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: candidate.fireAt },
      });
      if (candidate.visit && supabase && cloudConsent && data.pregnancy?.consented) {
        const { data: { session } } = await supabase.auth.getSession();
        if (session) {
          await queueCloudWrite({
            table: "reminders",
            operation: "upsert",
            payload: {
              pregnancy_id: data.pregnancy.id,
              user_id: session.user.id,
              milestone_key: candidate.visit.id,
              fire_at: candidate.fireAt.toISOString(),
            },
            onConflict: "pregnancy_id,user_id,milestone_key",
          });
        }
      }
    }
    setNotice(`Scheduled ${scheduled.length} reminder${scheduled.length === 1 ? "" : "s"} on this device.`);
  };

  const exportPdf = async () => {
    const visits = data.checkups.map((visit) => `
      <h2>${escapeHtml(visit.label)} — ${escapeHtml(new Date(visit.scheduledAt).toLocaleDateString())}</h2>
      <p>Status: ${escapeHtml(visit.status)} | Location: ${escapeHtml(visit.location || "—")} | Clinician: ${escapeHtml(visit.clinician || "—")}</p>
      <p>${escapeHtml(visit.notes || "")}</p>
      <p>BP: ${escapeHtml(visit.results.bloodPressure || "—")} | Weight: ${escapeHtml(visit.results.weight || "—")} kg | Fundal height: ${escapeHtml(visit.results.fundalHeight || "—")} cm | Urinalysis: ${escapeHtml(visit.results.urinalysis || "—")}</p>
      <p>Ultrasound notes: ${escapeHtml(visit.results.ultrasoundNotes || "—")}</p>
      <ul>${visit.items.map((item) => `<li>${item.done ? "✓" : "○"} ${escapeHtml(item.label)}: ${escapeHtml(item.result || "—")}</li>`).join("")}</ul>
    `).join("");
    const logs = data.logs.map((log) => `<li>${escapeHtml(new Date(log.loggedAt).toLocaleString())} — ${escapeHtml(log.type)}: ${escapeHtml(log.value)} ${escapeHtml(log.secondaryValue ?? "")}</li>`).join("");
    const html = `<html><body style="font-family:Arial;padding:24px;color:#243530"><h1>Tsins Agar pregnancy summary</h1><p>Due date: ${escapeHtml(data.pregnancy?.dueDate ?? "")}</p><p>Tracking summary only — not medical advice.</p>${visits}<h2>Measurements and notes</h2><ul>${logs}</ul></body></html>`;
    const file = await Print.printToFileAsync({ html });
    await Sharing.shareAsync(file.uri, { mimeType: "application/pdf", dialogTitle: "Share pregnancy summary" });
  };

  const deleteData = () => {
    Alert.alert("Delete your data?", "This permanently deletes this device's cached data and your cloud account data where available.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete data",
        style: "destructive",
        onPress: () => {
          void (async () => {
            if (supabase) {
              const { data: { session } } = await supabase.auth.getSession();
              if (session) {
                const { error } = await supabase.functions.invoke("delete-account");
                if (error) {
                  Alert.alert("Deletion failed", error.message);
                  return;
                }
                await clearCloudConsent(session.user.id);
                await supabase.auth.signOut({ scope: "local" });
              }
            }
            await Notifications.cancelAllScheduledNotificationsAsync();
            await clearCache();
            setCloudConsent(false);
            setData(EMPTY_DATA);
            setSelectedCheckup(null);
            setScreen("onboarding");
            setNotice("Device data deleted.");
          })().catch((error: unknown) => {
            Sentry.captureException(error);
            Alert.alert("Deletion failed", "Your data could not be fully deleted. Please retry.");
          });
        },
      },
    ]);
  };

  const title = screen === "checkup" ? "Checkup details"
    : screen === "invite" ? "Invite your partner"
      : screen === "charts" ? "Your charts"
        : screen === "triage" ? "Urgent care"
          : screen === "reminders" ? "Reminders"
            : screen === "export" ? "Export summary"
              : screen === "settings" ? "Settings"
                : screen === "logs" ? "Log entry"
                  : screen === "timeline" ? "Your timeline" : "Tsins Agar";

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      {screen !== "onboarding" && screen !== "triage" && (
        <View style={styles.header}>
          <View>
            <Text style={styles.brand}>TSINS AGAR</Text>
            <Text style={styles.headerTitle}>{title}</Text>
          </View>
          <View style={styles.connection}>
            <View style={[styles.statusDot, { backgroundColor: online ? colors.green : colors.orange }]} />
            <Text style={styles.connectionText}>{online ? "Online" : "Offline"}</Text>
          </View>
        </View>
      )}
      {notice ? (
        <Pressable style={styles.notice} onPress={() => setNotice("")}>
          <Text style={styles.noticeText}>{notice}  ×</Text>
        </Pressable>
      ) : null}
      <View style={styles.content}>
        {screen === "onboarding" && (
          <Onboarding
            onCreate={createPregnancy}
            onOAuth={(provider) => startOAuth(provider)}
            onSignIn={signInForJoin}
            onJoin={joinSharedPregnancy}
          />
        )}
        {screen === "timeline" && data.pregnancy && (
          <Timeline
            data={data}
            week={currentWeek}
            onOpenCheckup={(id) => { setSelectedCheckup(id); navigate("checkup"); }}
            onNavigate={navigate}
          />
        )}
        {screen === "checkup" && !activeCheckup && (
          <CheckupList checkups={data.checkups} onOpen={(id) => setSelectedCheckup(id)} />
        )}
        {screen === "checkup" && activeCheckup && (
          <CheckupDetail
            checkup={activeCheckup}
            onChange={updateCheckup}
            onOpenAttachment={(path) => void openAttachment(path).catch((error: unknown) => {
              Sentry.captureException(error);
              Alert.alert("Could not open attachment", error instanceof Error ? error.message : "The file is unavailable.");
            })}
            onAddAttachment={() => void addAttachment(activeCheckup).catch((error: unknown) => {
              Sentry.captureException(error);
              Alert.alert("Upload failed", error instanceof Error ? error.message : "The attachment could not be uploaded.");
            })}
            onBack={() => navigate("timeline")}
          />
        )}
        {screen === "invite" && <PartnerInvite cloudConsent={cloudConsent} />}
        {screen === "logs" && <LogForm onSave={saveLog} />}
        {screen === "charts" && <Charts data={data} bmi={data.prePregnancyBmi} onBmiChange={(bmi) => setData((current) => ({ ...current, prePregnancyBmi: bmi }))} />}
        {screen === "triage" && <Triage onBack={() => navigate(triageReturn)} />}
        {screen === "reminders" && (
          <ReminderScreen data={data} onChange={(reminders) => setData((current) => ({ ...current, reminders }))} onSchedule={() => void scheduleReminders().catch((error: unknown) => {
            Sentry.captureException(error);
            setNotice("Reminders could not be scheduled. Check notification permissions and try again.");
          })} />
        )}
        {screen === "export" && <ExportScreen onExport={() => void exportPdf().catch((error: unknown) => { Sentry.captureException(error); setNotice("PDF export could not be completed."); })} />}
        {screen === "settings" && <Settings data={data} cloudConsent={cloudConsent} onDelete={deleteData} onNavigate={navigate} />}
      </View>
      {data.pregnancy && screen !== "triage" && screen !== "onboarding" && (
        <View style={styles.bottomBar}>
          {tabs.map((tab) => (
            <Pressable key={tab.key} style={styles.tab} onPress={() => navigate(tab.key)}>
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

function Onboarding({ onCreate, onOAuth, onSignIn, onJoin }: {
  onCreate: (input: { dueDate: string; lmpDate: string; name: string; email: string; password: string; authMode: "signup" | "signin"; consent: boolean }) => Promise<void>;
  onOAuth: (provider: "apple" | "google") => Promise<void>;
  onSignIn: (email: string, password: string) => Promise<void>;
  onJoin: () => Promise<void>;
}) {
  const [dueDate, setDueDate] = useState("");
  const [lmpDate, setLmpDate] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"signup" | "signin">("signup");
  const [consent, setConsent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [hasSession, setHasSession] = useState(false);
  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession()
      .then(({ data: { session } }) => setHasSession(Boolean(session)))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not read the sign-in status."));
    const subscription = supabase.auth.onAuthStateChange((_event, session) => setHasSession(Boolean(session)));
    return () => subscription.data.subscription.unsubscribe();
  }, []);
  const submit = async () => {
    if ((dueDate && !isValidDate(dueDate)) || (lmpDate && !isValidDate(lmpDate))) {
      setError("Dates must use the valid YYYY-MM-DD format.");
      return;
    }
    if (!isValidDate(dueDate) && !isValidDate(lmpDate)) {
      setError("Enter a valid due date or last menstrual period as YYYY-MM-DD.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      if (consent && supabase) {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session && (!email || password.length < 6)) {
          setError("Sign in with a provider or enter your email and a password of at least 6 characters for cloud sync.");
          setLoading(false);
          return;
        }
      }
      await onCreate({ dueDate, lmpDate, name, email, password, authMode, consent });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Setup could not be completed.");
    } finally {
      setLoading(false);
    }
  };
  return (
    <ScrollView contentContainerStyle={styles.onboarding}>
      <Text style={styles.heroEyebrow}>A SHARED SPACE FOR TWO</Text>
      <Text style={styles.heroTitle}>Tsins Agar</Text>
      <Text style={styles.muted}>Keep the journey, visits, and notes together.</Text>
      <Text style={styles.sectionTitle}>Start with your dates</Text>
      <Field label="Estimated due date (YYYY-MM-DD)" value={dueDate} onChangeText={setDueDate} placeholder="2027-06-15" />
      <Field label="Last menstrual period (YYYY-MM-DD)" value={lmpDate} onChangeText={setLmpDate} placeholder="Enter this or a due date" />
      {(isValidDate(dueDate) || isValidDate(lmpDate)) ? (
        <Text style={styles.helper}>Estimated due date: {isValidDate(dueDate) ? dueDate : dueDateFromLmp(lmpDate)} · Gestational age: week {gestationalWeek(isValidDate(dueDate) ? dueDate : dueDateFromLmp(lmpDate))}</Text>
      ) : null}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Guideline set</Text>
        <Text style={styles.body}>{guidelineSet === "ethiopia" ? "Ethiopia · WHO-aligned standard low-risk visit schedule" : guidelineSet} (configured guideline set)</Text>
      </View>
      {supabase && (
        <>
          <Text style={styles.sectionTitle}>Create or sign in</Text>
          <View style={styles.row}>
            <Choice label="Create account" active={authMode === "signup"} onPress={() => setAuthMode("signup")} />
            <Choice label="Sign in" active={authMode === "signin"} onPress={() => setAuthMode("signin")} />
          </View>
          {authMode === "signup" && <Field label="Name" value={name} onChangeText={setName} placeholder="Your name" />}
          <Field label="Email" value={email} onChangeText={setEmail} placeholder="you@example.com" keyboardType="email-address" />
          <Field label="Password" value={password} onChangeText={setPassword} placeholder="At least 6 characters" secureTextEntry />
          <Text style={styles.helper}>Apple and Google sign-in can be configured through Supabase Auth.</Text>
          <View style={styles.row}>
            <Button label="Continue with Apple" onPress={() => void onOAuth("apple").catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Apple sign-in failed."))} />
            <Button label="Google" onPress={() => void onOAuth("google").catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Google sign-in failed."))} />
          </View>
          <Pressable style={styles.checkRow} onPress={() => setConsent((value) => !value)}>
            <Text style={styles.checkbox}>{consent ? "☑" : "□"}</Text>
            <Text style={styles.body}>I consent to securely sync this pregnancy to the cloud and share it with invited members.</Text>
          </Pressable>
          {authMode === "signin" && (
            <Button label="Sign in" onPress={() => {
              setLoading(true);
              setError("");
              void onSignIn(email, password).catch((caught: unknown) => {
                setError(caught instanceof Error ? caught.message : "Sign-in failed.");
              }).finally(() => setLoading(false));
            }} disabled={loading || !email || !password} />
          )}
          {hasSession && (
            <Button label="Join an invited shared pregnancy" onPress={() => {
              if (!consent) {
                setError("Accept cloud sharing consent before joining.");
                return;
              }
              setLoading(true);
              setError("");
              void onJoin().catch((caught: unknown) => {
                setError(caught instanceof Error ? caught.message : "Could not join the shared pregnancy.");
              }).finally(() => setLoading(false));
            }} disabled={loading || !consent} />
          )}
        </>
      )}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Important</Text>
        <Text style={styles.body}>Tsins Agar supports tracking and reminders only. It is not medical advice and does not diagnose or assess health.</Text>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Button label={loading ? "Setting up…" : "Continue"} onPress={() => void submit()} disabled={loading} />
      {!supabase && <Text style={styles.helper}>Local-only mode: add Supabase credentials to enable shared cloud sync.</Text>}
    </ScrollView>
  );
}

function Timeline({ data, week, onOpenCheckup, onNavigate }: { data: AppData; week: number; onOpenCheckup: (id: string) => void; onNavigate: (screen: ScreenName) => void }) {
  const upcoming = data.checkups.filter((item) => item.status === "scheduled").sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const thisWeek = upcoming.filter((item) => gestationalWeek(data.pregnancy?.dueDate ?? "", new Date(item.scheduledAt)) === week);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.weekCard}>
        <Text style={styles.weekEyebrow}>THIS WEEK</Text>
        <Text style={styles.weekNumber}>Week {week}</Text>
        <Text style={styles.weekSub}>What's due, together.</Text>
      </View>
      <Text style={styles.sectionTitle}>This week's checkups</Text>
      {thisWeek.length === 0 ? <Text style={styles.empty}>Nothing scheduled this week.</Text> : thisWeek.map((item) => <VisitCard key={item.id} checkup={item} onPress={() => onOpenCheckup(item.id)} />)}
      <Text style={styles.sectionTitle}>Upcoming</Text>
      {upcoming.slice(0, 4).map((item) => <VisitCard key={item.id} checkup={item} onPress={() => onOpenCheckup(item.id)} />)}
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
      <Text style={styles.helper}>Due date: {data.pregnancy?.dueDate}</Text>
    </ScrollView>
  );
}

function CheckupList({ checkups, onOpen }: { checkups: Checkup[]; onOpen: (id: string) => void }) {
  const sorted = checkups.slice().sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.sectionTitle}>All visits and screenings</Text>
      {sorted.length === 0 ? <Text style={styles.empty}>No visits are available on this device.</Text> : sorted.map((checkup) => (
        <VisitCard key={checkup.id} checkup={checkup} onPress={() => onOpen(checkup.id)} />
      ))}
    </ScrollView>
  );
}

function CheckupDetail({ checkup, onChange, onAddAttachment, onOpenAttachment, onBack }: {
  checkup: Checkup;
  onChange: (checkup: Checkup) => void;
  onAddAttachment: () => void;
  onOpenAttachment: (path: string) => void;
  onBack: () => void;
}) {
  const change = (patch: Partial<Checkup>) => onChange({ ...checkup, ...patch });
  const changeItem = (item: CheckupItem, patch: Partial<CheckupItem>) => change({ items: checkup.items.map((current) => current.id === item.id ? { ...current, ...patch } : current) });
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Pressable onPress={onBack}><Text style={styles.link}>‹ Back to timeline</Text></Pressable>
      <Text style={styles.sectionTitle}>{checkup.label}</Text>
      <Text style={styles.body}>{new Date(checkup.scheduledAt).toLocaleDateString()}</Text>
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
          <Choice key={days} label={`${days} days`} active={checkup.reminderDaysBefore === days} onPress={() => change({ reminderDaysBefore: days })} />
        ))}
      </View>
      <Text style={styles.sectionTitle}>Attachments</Text>
      <Button label="Choose and upload file" onPress={onAddAttachment} />
      {checkup.attachmentUrls.map((url) => <Pressable key={url} onPress={() => onOpenAttachment(url)}><Text style={styles.link} numberOfLines={1}>Open attachment · {url.split("/").pop()}</Text></Pressable>)}
    </ScrollView>
  );
}

function PartnerInvite({ cloudConsent }: { cloudConsent: boolean }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const send = async () => {
    if (!supabase) {
      setMessage("Cloud sync is not configured. Set up Supabase to invite a partner.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const cache = await readCache();
      if (!session || !cloudConsent || !cache.pregnancy?.consented || cache.pregnancy.id.startsWith("local-")) {
        setMessage("Sign in and accept cloud sharing consent before inviting a partner.");
        return;
      }
      const { data: result, error } = await supabase.functions.invoke("invite-partner", {
        body: { email, pregnancy_id: cache.pregnancy.id },
      });
      if (error) throw error;
      setMessage(result?.existingAccount
        ? "That email already has an account and has been added. Ask your partner to sign in."
        : "Invitation sent. Your partner can join from the email link.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The invitation could not be sent.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Share one timeline</Text>
        <Text style={styles.body}>Invite your partner by email. After they join, both members can read and update shared checkups and logs.</Text>
      </View>
      <Field label="Partner's email" value={email} onChangeText={setEmail} placeholder="partner@example.com" keyboardType="email-address" />
      <Button label={busy ? "Sending…" : "Send invite"} onPress={() => void send()} disabled={busy || !email.includes("@")} />
      {message ? <Text style={styles.helper}>{message}</Text> : null}
      <Text style={styles.helper}>The invited person must accept the Supabase email invitation and sign in using that email address.</Text>
    </ScrollView>
  );
}

function LogForm({ onSave }: { onSave: (entry: LogEntry, urgent: boolean) => void }) {
  const [type, setType] = useState<LogType>("weight");
  const [value, setValue] = useState("");
  const [secondary, setSecondary] = useState("");
  const [selectedWarnings, setSelectedWarnings] = useState<string[]>([]);
  const options: { value: LogType; label: string }[] = [
    { value: "weight", label: "Weight" }, { value: "bp", label: "Blood pressure" },
    { value: "fundal_height", label: "Fundal height" }, { value: "symptom", label: "Symptom" },
    { value: "note", label: "Note" }, { value: "movement", label: "Movement" },
  ];
  const urgent = hasWarningSign(value, secondary, selectedWarnings);
  const save = () => {
    if (!value.trim() && !selectedWarnings.length) return;
      const log: LogEntry = {
        id: createUuid(),
      type,
      value: selectedWarnings.length ? selectedWarnings.join(", ") : value.trim(),
      secondaryValue: secondary || undefined,
      loggedAt: new Date().toISOString(),
    };
    onSave(log, urgent);
    setValue("");
    setSecondary("");
    setSelectedWarnings([]);
  };
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.sectionTitle}>What would you like to log?</Text>
      <View style={styles.choiceWrap}>{options.map((option) => <Choice key={option.value} label={option.label} active={type === option.value} onPress={() => setType(option.value)} />)}</View>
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
      <Button label="Save log entry" onPress={save} disabled={!value.trim() && selectedWarnings.length === 0} />
      {type === "bp" && Number(value) >= 140 || type === "bp" && Number(secondary) >= 90 ? <Text style={styles.warningText}>High reading flag: consider sharing this entry with your provider. This app does not interpret readings.</Text> : null}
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
        <Text style={styles.helper}>Currently uses BMI {bmi}. Choose the closest pre-pregnancy BMI group below.</Text>
        <View style={styles.row}>
          <Choice label="BMI &lt;25" active={bmi < 25} onPress={() => onBmiChange(22)} />
          <Choice label="BMI 25–29.9" active={bmi >= 25 && bmi < 30} onPress={() => onBmiChange(27)} />
          <Choice label="BMI 30+" active={bmi >= 30} onPress={() => onBmiChange(32)} />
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

function Triage({ onBack }: { onBack: () => void }) {
  return (
    <SafeAreaView style={styles.triage}>
      <Text style={styles.triageIcon}>!</Text>
      <Text style={styles.triageTitle}>Contact your provider / go to ER now</Text>
      <Text style={styles.triageText}>A warning sign was recorded. Contact your healthcare provider or go to emergency care now. This app cannot assess your symptoms.</Text>
      <Button label="I understand" onPress={onBack} />
      <Text style={styles.triageDisclaimer}>Tracking only · Not medical advice</Text>
    </SafeAreaView>
  );
}

function ReminderScreen({ data, onChange, onSchedule }: { data: AppData; onChange: (value: AppData["reminders"]) => void; onSchedule: () => void }) {
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.sectionTitle}>Notification preferences</Text>
      <PreferenceRow label="Upcoming checkups" value={data.reminders.checkups} onValueChange={(checkups) => onChange({ ...data.reminders, checkups })} />
      <PreferenceRow label="Week milestones" value={data.reminders.milestones} onValueChange={(milestones) => onChange({ ...data.reminders, milestones })} />
      <Text style={styles.sectionTitle}>Custom reminder</Text>
      <Text style={styles.body}>Use the schedule's suggested offset or set one for every visit. A visit-specific setting takes precedence.</Text>
      <View style={styles.row}>
        <Choice label="Guideline" active={data.reminders.customDays === null} onPress={() => onChange({ ...data.reminders, customDays: null })} />
        {[0, 1, 2, 3, 5].map((days) => <Choice key={days} label={`${days}d`} active={data.reminders.customDays === days} onPress={() => onChange({ ...data.reminders, customDays: days })} />)}
      </View>
      <View style={styles.card}><Text style={styles.cardTitle}>Frequency</Text><Text style={styles.body}>By default, no more than two reminders are scheduled for any pregnancy week. Each partner can enable reminders on their own device.</Text></View>
      <Button label="Enable & schedule reminders" onPress={onSchedule} />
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

function Settings({ data, cloudConsent, onDelete, onNavigate }: { data: AppData; cloudConsent: boolean; onDelete: () => void; onNavigate: (screen: ScreenName) => void }) {
  const [policyOpen, setPolicyOpen] = useState(false);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.sectionTitle}>Privacy and account</Text>
      <Text style={styles.body}>Cloud sync on this device: {cloudConsent ? "consented" : "off / local-only"}</Text>
      <Pressable style={styles.listRow} onPress={() => setPolicyOpen((open) => !open)}><Text style={styles.body}>Privacy policy</Text><Text style={styles.link}>{policyOpen ? "Hide" : "View"}</Text></Pressable>
      {policyOpen && <Text style={styles.card}>Your data is stored on this device unless you consent to Supabase cloud sync. Shared pregnancy data is visible to its members. You can delete cached and cloud account data in this app. Publish a deployment-specific privacy policy before release.</Text>}
      <Button label="Reminder preferences" onPress={() => onNavigate("reminders")} />
      <Button label="Export PDF" onPress={() => onNavigate("export")} />
      <Text style={styles.sectionTitle}>Delete data</Text>
      <Text style={styles.body}>This removes the device cache and, when signed in, requests deletion of your cloud account and its owned pregnancy data.</Text>
      <Button label="Delete my data" destructive onPress={onDelete} />
      <Text style={styles.helper}>If a shared pregnancy is owned by another member, deleting your account removes your membership and personal account data; it does not delete the owner's pregnancy.</Text>
    </ScrollView>
  );
}

function VisitCard({ checkup, onPress }: { checkup: Checkup; onPress: () => void }) {
  return (
    <Pressable style={styles.visitCard} onPress={onPress}>
      <View style={styles.visitDate}><Text style={styles.visitMonth}>{new Date(checkup.scheduledAt).toLocaleDateString(undefined, { month: "short" }).toUpperCase()}</Text><Text style={styles.visitDay}>{new Date(checkup.scheduledAt).getDate()}</Text></View>
      <View style={styles.flex}><Text style={styles.cardTitle}>{checkup.label}</Text><Text style={styles.helper}>{checkup.items.filter((item) => item.done).length}/{checkup.items.length} checklist items · {checkup.status}</Text></View>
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
  return <Pressable onPress={onPress} disabled={disabled} style={[styles.button, small && styles.smallButton, destructive && styles.destructive, disabled && styles.disabled]}><Text style={styles.buttonText}>{label}</Text></Pressable>;
}

function Choice({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return <Pressable onPress={onPress} style={[styles.choice, active && styles.choiceActive]}><Text style={[styles.choiceText, active && styles.choiceTextActive]}>{label}</Text></Pressable>;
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

function createUuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    return (character === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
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
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 22, paddingTop: 10, paddingBottom: 14 },
  connection: { flexDirection: "row", alignItems: "center", gap: 6 },
  connectionText: { color: colors.slate, fontSize: 11 },
  brand: { color: colors.green, fontSize: 10, fontWeight: "800", letterSpacing: 2 },
  headerTitle: { color: colors.ink, fontSize: 23, fontWeight: "700", marginTop: 3 },
  statusDot: { width: 9, height: 9, borderRadius: 5, marginRight: 5 },
  content: { flex: 1 },
  page: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 26 },
  onboarding: { paddingHorizontal: 24, paddingTop: 42, paddingBottom: 32 },
  heroEyebrow: { fontSize: 10, letterSpacing: 2, color: colors.green, fontWeight: "800" },
  heroTitle: { fontSize: 39, fontWeight: "800", color: colors.greenDark, marginTop: 8 },
  muted: { color: colors.slate, fontSize: 15, marginTop: 8, marginBottom: 28 },
  sectionTitle: { color: colors.ink, fontWeight: "700", fontSize: 18, marginTop: 19, marginBottom: 10 },
  field: { marginTop: 12 },
  fieldLabel: { color: colors.ink, fontSize: 13, fontWeight: "600", marginBottom: 7 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: 12, paddingHorizontal: 13, paddingVertical: 12, color: colors.ink, fontSize: 15, minHeight: 47 },
  multiline: { minHeight: 90, textAlignVertical: "top" },
  inlineInput: { borderBottomWidth: 1, borderColor: colors.line, paddingVertical: 8, paddingHorizontal: 6, color: colors.ink, fontSize: 14, marginLeft: 26 },
  helper: { color: colors.slate, fontSize: 12, lineHeight: 18, marginTop: 7 },
  body: { color: colors.ink, fontSize: 14, lineHeight: 21 },
  card: { backgroundColor: colors.white, borderColor: colors.line, borderWidth: 1, borderRadius: 16, padding: 16, marginTop: 12 },
  cardTitle: { color: colors.ink, fontSize: 15, fontWeight: "700", marginBottom: 4 },
  button: { minHeight: 49, borderRadius: 13, backgroundColor: colors.green, justifyContent: "center", alignItems: "center", paddingHorizontal: 18, marginTop: 16 },
  smallButton: { minHeight: 44, marginTop: 0 },
  destructive: { backgroundColor: colors.warning },
  disabled: { opacity: 0.5 },
  buttonText: { color: colors.white, fontSize: 15, fontWeight: "700" },
  row: { flexDirection: "row", gap: 8, alignItems: "center", marginTop: 12 },
  flex: { flex: 1 },
  choiceWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 9 },
  choice: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 20, backgroundColor: colors.white, borderColor: colors.line, borderWidth: 1, alignSelf: "flex-start" },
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
  triage: { flex: 1, justifyContent: "center", backgroundColor: "#FFF6F4", padding: 28 },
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
