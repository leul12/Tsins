import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

// Development builds may use a local test server over HTTP.
if (url && !url.startsWith("https://") && !__DEV__) {
  throw new Error("Supabase must use HTTPS for encrypted data in transit.");
}

export const supabase = url && anonKey
  ? createClient(url, anonKey, {
    auth: {
      storage: AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  })
  : null;

export const sentryDsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
