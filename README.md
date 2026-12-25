# Tsins Agar

Tsins Agar is an Expo/React Native pregnancy tracking app for a pregnant person and an invited partner. It shares a pregnancy timeline, checkups, and logs. It is for tracking and reminders only; it does not provide medical advice, diagnosis, or reassurance.

## Requirements

- Node.js LTS and npm
- Expo Go or iOS/Android development tooling
- A Supabase project (optional for the local-only demo; required for shared accounts and cloud sync)

## Setup

1. Copy `.env.example` to `.env` and set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
2. Install dependencies with `npm install`.
3. Apply `supabase/migrations/202612250001_initial_schema.sql` in the Supabase SQL editor or using the Supabase CLI.
4. Run `supabase/seed.sql` to load the default Ethiopia/WHO-aligned visit schedule.
5. Deploy `supabase/functions/invite-partner`, `supabase/functions/accept-partner-invite`, and `supabase/functions/delete-account` with the Supabase CLI. Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `APP_SCHEME=tsinsagar` as function secrets.
6. Start the app using `npm start`; scan the QR code with Expo Go.

Without Supabase environment variables, the app runs in local-only mode. Local-only data remains on this device and is not shared with a partner. Cloud sync is enabled only after a user accepts the consent screen.

## Configuration and behavior

- The Ethiopia guideline set is the default. Set `EXPO_PUBLIC_GUIDELINE_SET` to a configured `guideline_set` in `guideline_items` to choose another deployment-provided schedule; additional guideline sets/localization are intentionally not included.
- Email/password and Apple/Google OAuth sign-in are available. Configure the providers in Supabase Auth and allow `tsinsagar://auth/callback` and `tsinsagar://invite` redirects. Both partners must consent to cloud sharing on their own device before that device fetches or syncs shared data.
- The database generates scheduled visits and milestone rows through a Postgres trigger when a pregnancy is created. Because the schedule has repeat intervals, individual visits are generated across the pregnancy and deduplicated.
- Reminders are scheduled as local Expo notifications on each signed-in device, so each partner must enable notifications on their own device. Configure Expo push credentials and a push-token delivery service before using remote push delivery while the app is closed.
- Offline changes are stored locally and retried when connectivity returns. A member can only sync data for pregnancies where they are a member.
- The warning-sign interstitial is shown for explicit bleeding, severe pain, severe headache/blurred vision, or reduced fetal movement selections. It instructs the user to contact a provider or go to emergency care now and makes no diagnosis.
- Export generates a PDF from the visits and measurements available on the current device/account.
- Before store submission, publish a privacy policy, configure production OAuth providers and push credentials, and review the data-retention and deletion process for your deployment.

## Privacy and safety

Cloud sync requires consent. The client never embeds the service-role key. RLS policies enforce pregnancy membership; privileged invitation and account deletion operations are performed in Edge Functions after checking the caller's identity. TLS is enforced by Supabase HTTPS connections. Use only a deployed Supabase project with TLS enabled.

This app is not a substitute for clinical care. If an urgent warning sign is selected, contact a healthcare provider or go to emergency care now.
