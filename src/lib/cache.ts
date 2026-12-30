import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppData, EMPTY_DATA } from "../types";

const DATA_KEY = "tsins-agar:data:v1";
const CONSENT_PREFIX = "tsins-agar:cloud-consent:";
let dataWriteLock: Promise<void> = Promise.resolve();

export async function readCache(): Promise<AppData> {
  const stored = await AsyncStorage.getItem(DATA_KEY);
  return stored ? { ...EMPTY_DATA, ...JSON.parse(stored) as Partial<AppData> } : EMPTY_DATA;
}

export async function writeCache(data: AppData): Promise<void> {
  const write = dataWriteLock.then(() => AsyncStorage.setItem(DATA_KEY, JSON.stringify(data)));
  dataWriteLock = write.then(() => undefined, () => undefined);
  await write;
}

export async function clearCache(): Promise<void> {
  await dataWriteLock;
  const consentKeys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(CONSENT_PREFIX));
  await AsyncStorage.multiRemove([DATA_KEY, ...consentKeys]);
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
