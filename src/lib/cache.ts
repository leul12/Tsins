import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppData, EMPTY_DATA } from "../types";

const DATA_KEY = "tsins-agar:data:v1";
const QUEUE_KEY = "tsins-agar:sync-queue:v1";
const CONSENT_PREFIX = "tsins-agar:cloud-consent:";
let queueLock: Promise<void> = Promise.resolve();
let dataWriteLock: Promise<void> = Promise.resolve();

export interface QueuedWrite {
  table: string;
  operation: "upsert" | "delete";
  payload: Record<string, unknown>;
  onConflict?: string;
}

export async function readCache(): Promise<AppData> {
  const stored = await AsyncStorage.getItem(DATA_KEY);
  return stored ? { ...EMPTY_DATA, ...JSON.parse(stored) as Partial<AppData> } : EMPTY_DATA;
}

export async function writeCache(data: AppData): Promise<void> {
  const write = dataWriteLock.then(() => AsyncStorage.setItem(DATA_KEY, JSON.stringify(data)));
  dataWriteLock = write.then(() => undefined, () => undefined);
  await write;
}

export async function enqueueWrite(write: QueuedWrite): Promise<void> {
  await withQueueLock(async () => {
    const current = await readQueue();
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([...current, write]));
  });
}

export function withQueueLock<T>(work: () => Promise<T>): Promise<T> {
  const result = queueLock.then(work, work);
  queueLock = result.then(() => undefined, () => undefined);
  return result;
}

export async function readQueue(): Promise<QueuedWrite[]> {
  const stored = await AsyncStorage.getItem(QUEUE_KEY);
  return stored ? JSON.parse(stored) as QueuedWrite[] : [];
}

export async function replaceQueue(queue: QueuedWrite[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

export async function clearCache(): Promise<void> {
  const consentKeys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(CONSENT_PREFIX));
  await AsyncStorage.multiRemove([DATA_KEY, QUEUE_KEY, ...consentKeys]);
}

export async function hasCloudConsent(userId: string): Promise<boolean> {
  return (await AsyncStorage.getItem(`${CONSENT_PREFIX}${userId}`)) === "true";
}

export async function saveCloudConsent(userId: string): Promise<void> {
  await AsyncStorage.setItem(`${CONSENT_PREFIX}${userId}`, "true");
}

export async function clearCloudConsent(userId: string): Promise<void> {
  await AsyncStorage.removeItem(`${CONSENT_PREFIX}${userId}`);
}
