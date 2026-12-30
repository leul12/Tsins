# Tsins Agar

Tsins Agar is an Expo/React Native pregnancy tracking app for a pregnant person and an invited partner. It shares a pregnancy timeline, checkups, and logs. It is for tracking and reminders only; it does not provide medical advice, diagnosis, or reassurance.

## Requirements

- Node.js LTS and npm
- Expo Go or iOS/Android development tooling
- A Supabase project (optional for the local-only demo; required for shared accounts and cloud sync)

## Setup

1. Copy `.env.example` to `.env` for local development, or `.env.production` for release builds. Set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` to the Supabase project URL and publishable (or legacy anon) key. These env files are gitignored. Never put a service-role key in the app.
2. Install dependencies with `npm install`.
3. Initialize the Supabase CLI once with `npx supabase@latest init`, authenticate locally with `npx supabase@latest login`, and link the project with `npx supabase@latest link --project-ref <project-ref>`. The CLI may prompt for the database password; enter it locally and never share it in chat.
4. Apply the migrations in order with `npx supabase@latest db push --remote` (preview first with `--dry-run`). Run `supabase/seed.sql` once in the linked project's SQL Editor to load the default suggested visit schedule.
5. Deploy `supabase/functions/invite-partner`, `supabase/functions/accept-partner-invite`, and `supabase/functions/delete-account` with `npx supabase@latest functions deploy <function-name> --project-ref <project-ref>`. Supabase supplies the standard `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` function environment variables; never expose the service-role key in the app.
6. In Supabase Auth URL Configuration, use `https://tsinsagar.com` as the Site URL and add `https://tsinsagar.com/auth/` to the redirect allow list. Invitation, confirmation, and password-reset emails open that page, so upload `cpanel-site` before inviting anyone. Set the minimum password length to 8 and configure a custom SMTP sender; the built-in one is limited to a few emails an hour.
7. Start the app using `npm start`; scan the QR code with Expo Go.

Without Supabase environment variables, the app runs in local-only mode. Local-only data remains on this device and is not shared with a partner. Cloud sync is enabled only after a user accepts the consent screen.

## Test on a laptop with an Android emulator

Install Android Studio and Node.js first. Install dependencies once from the project root with `npm install`. In the PowerShell terminals below, replace the project path if your checkout is elsewhere.

1. In Terminal 1, list available simulators and start one. This project was tested with the `Pixel_Fold` AVD; use the AVD name shown by `-list-avds` if yours differs:

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
& "$env:ANDROID_HOME\emulator\emulator.exe" -list-avds
& "$env:ANDROID_HOME\emulator\emulator.exe" -avd Pixel_Fold
```

2. In Terminal 2, start Expo from the project folder. Keep this terminal open while testing; `--lan` lets the Android emulator reach Metro on the computer:

```powershell
Set-Location "C:\path\to\Tsins"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
npx expo start --lan --port 8081
```

3. In Terminal 3, build/install the x86_64 emulator app and open it. This first build can take a few minutes:

```powershell
Set-Location "C:\path\to\Tsins"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:JAVA_HOME = "$env:ProgramFiles\Android\Android Studio\jbr"
$env:JAVA_TOOL_OPTIONS = "--enable-native-access=ALL-UNNAMED"
$env:ORG_GRADLE_PROJECT_reactNativeArchitectures = "x86_64"
npx expo run:android --no-bundler
```

After the first install, leave Metro running in Terminal 2 and reopen the app with this command from any terminal:

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" shell monkey -p com.tsinsagar.app 1
```

Metro refreshes JavaScript changes as you save. Press `r` in the Metro terminal to reload manually. Press `Ctrl+C` in the Metro terminal to stop it; close the emulator window to stop the simulator. `adb devices -l` lists connected emulators and phones. Avoid `--localhost` for this setup; the emulator needs to reach Metro through the computer's LAN address.

The app runs in the emulator and connects to the local Expo development server. Without Supabase credentials, create a local-only pregnancy to test the onboarding, week-by-week timeline, visits, logs, charts, reminders, and settings. Use Settings → Pregnancy dating to enter the clinician-confirmed completed weeks, extra days, and assessment date; the tracking age and estimated due date recalculate from that confirmation. Existing appointment dates are not moved. On a shared cloud pregnancy, apply the migrations first; dating changes are synced to the pregnancy owner’s shared record.

Run the focused pregnancy-date tests and the TypeScript check with `npm test` and `npm run typecheck`.

## cPanel app showcase website

`cpanel-site` is a standalone, static landing page for showcasing the Tsins Agar mobile app. It does not run or export the React Native app in a browser and needs no Node.js runtime on the hosting account.

Upload the contents of `cpanel-site` (including the hidden `.htaccess` file) into the domain's `public_html` directory in cPanel File Manager, and enable HTTPS. The download button links to `downloads/TsinsAgar-Android.apk`. APKs and zip archives are not stored in this repository, so after cloning, build the APK (see below) and copy it to `cpanel-site/downloads/` before uploading.

## Local Android test APK (Windows)

Install Android Studio with the Android SDK and a compatible JDK. From the project root, build a locally signed debug APK:

```powershell
$env:JAVA_HOME = "$env:ProgramFiles\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:JAVA_TOOL_OPTIONS = "--enable-native-access=ALL-UNNAMED"
npx expo prebuild --platform android
Push-Location android
.\gradlew.bat assembleDebug --max-workers=2 -PreactNativeArchitectures=arm64-v8a
Pop-Location
```

The APK is written to `android\app\build\outputs\apk\debug\app-debug.apk`. This debug-signed APK targets 64-bit ARM Android devices; it is for testing, not a production Play Store release.

## Production APK for direct download

Release APKs must use a private signing key that is kept for every future update. Never use the debug key or commit the release key/passwords. On Windows, generate a key outside the repository with Android Studio's `keytool`:

```powershell
$keytool = "$env:ProgramFiles\Android\Android Studio\jbr\bin\keytool.exe"
$keystore = "$env:USERPROFILE\.android\tsins-agar-release.keystore"
New-Item -ItemType Directory -Force (Split-Path $keystore) | Out-Null
& $keytool -genkeypair -v -keystore $keystore -alias tsinsagar-upload -keyalg RSA -keysize 2048 -validity 10000
```

Choose and safely back up a strong keystore password when prompted. Add these properties to `%USERPROFILE%\.gradle\gradle.properties` (create the `.gradle` directory/file if needed); do not put passwords in project files or source control:

```properties
TSINS_AGAR_RELEASE_STORE_FILE=C:/Users/<your-user>/.android/tsins-agar-release.keystore
TSINS_AGAR_RELEASE_STORE_PASSWORD=<your-keystore-password>
TSINS_AGAR_RELEASE_KEY_ALIAS=tsinsagar-upload
TSINS_AGAR_RELEASE_KEY_PASSWORD=<your-key-password>
```

Build the signed production APK from `android`:

```powershell
.\gradlew.bat assembleRelease "-PreactNativeArchitectures=armeabi-v7a,arm64-v8a"
```

The result is `android\app\build\outputs\apk\release\app-release.apk`. To distribute from the cPanel showcase, copy it to `cpanel-site\downloads\TsinsAgar-Android.apk`, then upload the updated showcase files to `public_html` over HTTPS. Verify that the download URL returns an APK content type and not the site's HTML fallback. Direct APK installs require users to allow installs from their browser; Android updates must be signed with the same key. Back up the keystore and both passwords securely.

## Configuration and behavior

- The Ethiopia guideline set is the default. Set `EXPO_PUBLIC_GUIDELINE_SET` to a configured `guideline_set` in `guideline_items` to choose another deployment-provided schedule; additional guideline sets/localization are intentionally not included.
- Sign-in is by email and password. A partner invited by email chooses a password on `https://tsinsagar.com/auth/`, then signs in to the app. Someone who already has an account signs in and chooses to join. Both partners consent on their own device before it fetches shared data.
- An account opens its existing pregnancy when it signs in; the app never creates a second one. A phone-only pregnancy can be moved to an account from Settings.
- The database generates scheduled visits and milestone rows through a Postgres trigger when a pregnancy is created. Because the schedule has repeat intervals, individual visits are generated across the pregnancy and deduplicated.
- A user can replace the initial LMP/due-date estimate with weeks and days confirmed by a clinician or ultrasound, dated to the assessment day. The app advances that age from the assessment date and calculates a revised due date; it does not interpret ultrasound data or move existing appointments.
- Reminders are scheduled as local Expo notifications on each signed-in device, so each partner must enable notifications on their own device. Configure Expo push credentials and a push-token delivery service before using remote push delivery while the app is closed.
- Offline changes are queued per row and changed column (`src/lib/queue.ts`), retried when connectivity returns, and laid over anything fetched meanwhile, so live updates do not replace unsent edits.
- The warning-sign interstitial is shown for explicit bleeding, severe pain, severe headache/blurred vision, reduced fetal movement, and similar selections, and for blood pressure of 160/110 or higher. It instructs the user to contact a provider or go to emergency care now and makes no diagnosis.
- Export generates a PDF from the visits and measurements available on the current device/account.
- Before store submission, complete the owner and contact details in `cpanel-site/privacy` and `cpanel-site/delete-account`, and review the data-retention and deletion process for your deployment.

## Privacy and safety

Cloud sync requires consent. The client never embeds the service-role key. RLS policies enforce pregnancy membership; privileged invitation and account deletion operations are performed in Edge Functions after checking the caller's identity. TLS is enforced by Supabase HTTPS connections. Use only a deployed Supabase project with TLS enabled.

This app is not a substitute for clinical care. If an urgent warning sign is selected, contact a healthcare provider or go to emergency care now.
