# Deploying Kira Makan

This guide takes Kira Makan from your PC to your phone:

- **Vercel** hosts the app as static files, built from your GitHub repo.
- **Supabase** runs the sign-in (email and password), keeps the synced copy of your diary in its database, and runs the `estimate` Edge Function, which holds your Anthropic API key as a secret.
- **Anthropic** (Claude) reads typed meals and photos the offline catalogue can't.
- **Google Drive** (optional) keeps your meal photos, in a folder the app creates; the app can see only that folder's files.
- **Supabase** also sends reminders to the installed app (optional): a scheduled job runs the `send-reminders` Edge Function every 5 minutes.

```
Phone (installed app from Vercel)
  ├─ your diary: on the phone (IndexedDB), works offline, no account needed
  ├─ sync (signed in) ──► Supabase database: sync_* functions ──► your rows in sync_rows
  │                         a laptop restores from the same copy and stays in step
  ├─ AI estimate ──► Supabase Edge Function "estimate" ──► Claude API
  │                    checks: signed-in user, email on ALLOWED_EMAILS, web origin on ALLOWED_ORIGIN
  ├─ meal photos (connected) ──► your Google Drive: "Kira Makan photos" (drive.file)
  └─ reminders (optional) ◄── Supabase: pg_cron every 5 min ──► send-reminders ──► the browser's push service
```

Sign-in protects two things: the synced copy of your diary and the AI function. The app works fully without an account. Signing in keeps a copy of your diary in your Supabase database, so a second device such as a laptop can restore it and stay in sync, and it unlocks AI estimates. The copy holds your meals, weights, goals, Places and settings as plain JSON: through the app only your own account can read it, and you can see it yourself in the Supabase dashboard (so can anyone else you give access to the project). Photos stay on the phone unless you connect Google Drive (Part 9). You sign in with your email and a password, typed in the app (your password manager fills it in), and the phone stays signed in. Supabase sends no email at all. An emailed link would open Safari instead of the installed iPhone app, and new free Supabase projects can't change the built-in email to carry a code instead. New sign-ups are blocked: only the account you create yourself can sign in.

Plan on about 50 minutes, plus 15 for Part 9 and 20 for Part 10. Steps are numbered straight through, so the troubleshooting table can point back at them.

## Before you start

- Node.js 20.19 or later (`node --version`; this project is developed on Node 24), Git, and this repo pushed to GitHub.
- A Vercel account connected to GitHub, a Supabase account (the free plan is enough) and an Anthropic Console account.
- The email address you'll sign in with on the phone, and a password manager to make and keep its password (on iPhone, the built-in Passwords app works). No email is ever sent to the address, so any address you own works.

Run every command from the project folder, `C:\GitHub\nutrition-tracker`, in PowerShell or Git Bash. Commands are the same in both unless a step says otherwise.

> If PowerShell answers `npx` with "running scripts is disabled on this system", use Git Bash instead, or type `npx.cmd` wherever this guide says `npx`.

Dashboards change their wording now and then. Where a label might differ, the step says what to look for instead.

---

## Part 1 · Anthropic API key, credit and spend limit

1. Go to [platform.claude.com](https://platform.claude.com) and sign in, or create an account.
2. Add credit. Open [Billing](https://platform.claude.com/settings/billing) (`platform.claude.com/settings/billing`), add a payment method and buy a small amount of credit; US$5–10 lasts months for one person (see [Costs](#costs)). If the label differs, look for **Buy credits** or **Add credits**. Leave automatic reload off, so the credit you bought is the most you can spend.
3. Set a monthly spend limit. On the same Billing page, in **Spend limits**, click **Set limit** (or **Adjust limit**), enter `10` and save. When usage reaches it, AI estimates stop until next month and the app falls back to offline estimates.
4. Create the key. Open [API keys](https://platform.claude.com/settings/keys) (`platform.claude.com/settings/keys`), click **Create key**, name it `kira-makan`, pick an expiration (with an expiring key you'll repeat step 29 when it runs out) and set **Linked account** to yourself. Copy the key (it starts with `sk-ant-`): the Console shows it only once. Keep it in your password manager.

The key goes in exactly two places: `.env.local` on your PC (part 2) and the Supabase secrets (part 5). Never in a `VITE_` variable, on Vercel, or in a commit.

## Part 2 · Try AI estimates locally

5. Install dependencies:

   ```
   npm install
   ```

6. Create `.env.local` from the example:

   ```
   # PowerShell
   Copy-Item .env.example .env.local
   # Git Bash
   cp .env.example .env.local
   ```

   Open it (`notepad .env.local` or `code .env.local`) and set these two lines, leaving `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY` empty for now:

   ```
   VITE_ESTIMATE_URL=/api/estimate
   ANTHROPIC_API_KEY=sk-ant-...your key...
   ```

   `.env.local` is git-ignored and stays on your PC. With the Supabase lines empty, the dev server answers `/api/estimate` itself, without sign-in.

7. Start the app:

   ```
   npm run dev
   ```

   Open <http://localhost:5173>.

8. Tap **Explore with sample data**. Go to **More → Settings → AI estimates**: the note reads "AI estimates run through the dev server." Pick **Always** for this test.
9. Tap the round **Log** button in the middle of the bottom bar, type `nasi goreng kampung, teh o ais limau` and tap **Estimate**. The terminal running `npm run dev` prints a line starting with `[estimate]` with the item count and token counts: the AI answered.
10. Set **AI estimates** back to **When needed**, then stop the dev server with Ctrl+C.

## Part 3 · Supabase project, sign-in and sync storage

11. Open the [Supabase dashboard](https://supabase.com/dashboard) and click **New project**. Name it `kira-makan`, generate a database password and save it in your password manager (the app reaches the database only through Supabase's API and never needs this password, but Supabase asks for one), and set **Region** to **Southeast Asia (Singapore)**. Create the project and wait a minute or two until it's ready.
12. Note the **project ref**: the part after `/project/` in the dashboard's address bar, for example `abcdefghijklmnopqrst`. Your project URL is `https://<project-ref>.supabase.co`. (The **Connect** button at the top of the dashboard shows the URL too.)
13. Copy the public key. Go to **Settings → API Keys** and copy the **Publishable key** (`sb_publishable_...`). If your project shows only legacy keys, copy the **anon** key (a long `eyJ...` key) instead. Both are public by design; never copy a secret or `service_role` key into the app.
14. Add yourself as the only user. First make the password: in your password manager, generate a random one of 20 to 64 characters (Supabase refuses passwords over 72) and save it as "Kira Makan" with your email. Then go to **Authentication → Users**, click **Add user → Create new user**, enter that email and paste the password, tick **Auto Confirm User** and create the user. If the labels differ, look for the option that creates a user directly rather than sending an invitation. The tick matters: an unconfirmed user can't sign in. Supabase never emails this address, so any address you own works; step 29 puts the same one on the function's allow list.
15. Check that email sign-in is on. Go to **Authentication → Sign In / Providers** and open **Email**. Make sure it's enabled (password sign-in is part of it) and save. The **Email OTP** settings on that page don't matter: the app doesn't use codes.
16. Block new sign-ups. On the same page, turn off **Allow new users to sign up** and save. If the label differs, look for **Enable sign ups** or **User Signups**. Leave anonymous sign-ins off. Existing users (you) can still sign in.
17. Skip the email settings. The app never asks Supabase to send email, so leave **Emails** (templates) and **SMTP Settings** as they are. New free projects can't edit the built-in email templates anyway, and the built-in sender only reaches your Supabase team, about 2 emails an hour; none of that affects password sign-in.
18. Leave the rate limits alone. What stops anyone guessing your password is its length: a random 20-character password can't be guessed in any useful time. Supabase also limits how often one internet connection can sign in. Password sign-ins count against the **token** limit in **Authentication → Rate Limits** (it says token refreshes; signing in uses the same endpoint), not the "sign-ups and sign-ins" one. Leave both at their defaults: one person never comes close, and lowering the token limit would also slow the background refreshes that keep your phone signed in.
19. Create the sync storage. Open **SQL Editor**, start a new query (**New query**, or the **+** button), paste the whole of `supabase/sync.sql` from this repo and click **Run**. It should end with a success message and no rows. It creates two tables, `sync_accounts` and `sync_rows`, and the four functions the app calls (`sync_hello`, `sync_pull`, `sync_keys`, `sync_push`). Each signed-in user can read only their own rows, the tables can only be changed through those functions, and nothing is open to signed-out callers. If the editor warns about a destructive operation, that's the file's `drop policy if exists` lines, which make it safe to run again: confirm. Always paste it this way: don't move it into `supabase/migrations`, because `npx supabase db push` doesn't know it already ran and would run it again.
20. Check it. In a new query, paste the whole of `supabase/sync-selftest.sql` and click **Run**. It acts as the user from step 14, tries each sync rule against the real tables and then rolls everything back, so it changes nothing. A success message means every check passed. A failed check stops with an error that names it, such as `a new row applies`: run step 19 again, then this step. "Sign in to sync" means there's no user yet: do step 14 first. The file's first lines also describe an optional check that signed-out callers are refused.

## Part 4 · Vercel

21. Make sure the latest code, including `vercel.json` at the repo root, is pushed to GitHub. Never commit `.env.local`.
22. Go to [vercel.com/new](https://vercel.com/new). Under **Import Git Repository**, pick your repo and click **Import**. If the repo isn't listed, use the option to adjust the GitHub app's permissions and give Vercel access to it.
23. On **Configure Project**:
    - **Project Name**: `kira-makan`. The production address becomes `https://kira-makan.vercel.app` when that name is free; otherwise Vercel adds a suffix.
    - **Framework Preset**: Vite. `vercel.json` also sets it, along with the build command (`npm run build`) and output directory (`dist`), so leave **Build and Output Settings** as they are.
    - **Root Directory**: the repo root (`./`).
    - **Environment Variables**: add two variables for all environments:

      | Name | Value |
      |---|---|
      | `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` (step 12, no trailing slash) |
      | `VITE_SUPABASE_KEY` | the publishable or anon key from step 13 |

      If Vercel asks for a type, **Config** is fine: both values are public. Don't add `VITE_ESTIMATE_URL`; the app derives `https://<project-ref>.supabase.co/functions/v1/estimate` itself. Never add `ANTHROPIC_API_KEY` to Vercel.
24. Click **Deploy** and wait for the build to finish. Open the project's **Domains** (or the production deployment) and note the production address, for example `https://kira-makan.vercel.app`. Use this exact origin, with no trailing slash, in steps 29 and 33. Also add it as the website of the "Kira Makan" entry in your password manager (step 14), so the phone offers the login when you sign in (step 37).
25. Check it on your PC: open `https://<your-app>.vercel.app/diary` directly. The app should load, not a 404. On the welcome screen, **Restore from your account** now sits under **Get started**: the build picked up Supabase. Tap **Explore with sample data**, then open **More → Settings**: the first group is **Account and sync**, and its **Account** row says "Sign in to sync and use AI estimates". Don't sign in on the PC yet. A diary set up here would become the account's copy before the phone's, and the phone would then ask which one to keep; step 42 brings the phone's diary to the PC instead. AI estimates also need part 5 first.

`vercel.json` serves every app route (such as `/diary` or `/more/pots/123`) from `index.html`, while real files (`/assets/…`, `sw.js`, `workbox-*.js`, `manifest.webmanifest`, `/icons/…`) are served as they are. It also sets caching (hashed assets for a year, `sw.js` and the manifest always revalidated) and security headers, including a Content-Security-Policy that allows network calls only to this site and `https://*.supabase.co`.

## Part 5 · The estimate Edge Function

26. Check the Supabase CLI runs through npx (answer `y` if npx offers to download the `supabase` package):

    ```
    npx supabase --version
    ```

27. Log in. A browser window opens; approve it and come back to the terminal:

    ```
    npx supabase login
    ```

28. Link this folder to your project (replace the ref with yours from step 12). If it asks for the database password, press Enter to skip, or paste the one from step 11:

    ```
    npx supabase link --project-ref abcdefghijklmnopqrst
    ```

29. Set the function's secrets. Create the file `supabase/.env.secrets` in your editor (git ignores every `.env.*` file except `.env.example`, so it stays on your PC) with your values:

    ```
    ANTHROPIC_API_KEY=sk-ant-...your key...
    ALLOWED_EMAILS=you@example.com
    ALLOWED_ORIGIN=https://kira-makan.vercel.app,http://localhost:5173
    ```

    Then push it and check the names are there (values show as hashes):

    ```
    npx supabase secrets set --env-file supabase/.env.secrets
    npx supabase secrets list
    ```

    - `ALLOWED_EMAILS`: who may use AI estimates, comma-separated, case doesn't matter. Empty means nobody.
    - `ALLOWED_ORIGIN`: the web origins allowed to call the function, comma-separated, exactly as the browser shows them (`https://`, no trailing slash). `http://localhost:5173` is only needed if you run the dev app against the deployed function (see "Testing locally against Supabase" below). A `*` stands for part of one host label, so `https://kira-makan-*-yourteam.vercel.app` covers Vercel preview addresses.
    - New secret values apply right away; no redeploy needed.

    You can also set them inline, but the key then lands in your shell history. Quote each `NAME=value`, because PowerShell can split an unquoted comma list:

    ```
    npx supabase secrets set "ANTHROPIC_API_KEY=sk-ant-..." "ALLOWED_EMAILS=you@example.com" "ALLOWED_ORIGIN=https://kira-makan.vercel.app"
    ```

30. Regenerate the catalogue the function bundles, so it matches the app's food list:

    ```
    npm run build:estimate-catalogue
    ```

    It prints `Wrote … catalogue entries to supabase/functions/estimate/catalogue.json`.

31. Deploy the function:

    ```
    npx supabase functions deploy estimate --no-verify-jwt --use-api
    ```

    `--use-api` bundles the function on Supabase's servers, so you don't need Docker. `--no-verify-jwt` matches `supabase/config.toml`: the function checks the signed-in user's token itself (this works with both publishable and legacy anon keys), so the platform's own check stays off.

32. Check it's guarding the door. In PowerShell use `curl.exe` (plain `curl` is a different command there); in Git Bash use `curl`:

    ```
    curl.exe -i -X POST https://abcdefghijklmnopqrst.supabase.co/functions/v1/estimate
    ```

    Expect `HTTP/… 401` and `{"error":"Sign in to use AI estimates.","code":"notSignedIn"}`. That answer comes from your function: it's deployed and refuses callers who aren't signed in. A 401 with a different message (such as "Invalid JWT") means the platform check is on: redeploy with step 31 exactly as written.

## Part 6 · Finish the Supabase settings

33. Go to **Authentication → URL Configuration** and set **Site URL** to your production address from step 24 (it starts as `http://localhost:3000`). Save. Sign-in sends no email, so this is a safety net: if Supabase ever does send one (say, from a button in its dashboard), any link in it points at your app instead of `localhost`.

## Part 7 · On the phone

34. Install the app:
    - **iPhone**: open the production address in **Safari** (not an in-app browser). Tap **Share** (the square with an arrow; on recent iOS it can sit behind the **⋯** button next to the address bar), scroll to **Add to Home Screen**, keep **Open as Web App** on, and tap **Add**.
    - **Android**: open it in **Chrome**, tap **⋮**, then **Add to Home screen** or **Install app**, and confirm. The welcome screen may also offer its own install button.
35. Open Kira Makan **from the Home Screen icon**, not from the browser. On iPhone the installed app keeps its own data, separate from Safari: anything entered in a Safari tab doesn't carry over.
36. Tap **Get started** and run setup (about 2 minutes). Or tap **Explore with sample data** to look around first; later, **More → Settings → Leave demo and start fresh** clears the sample data and opens setup. Sample data never syncs. If your account already holds a diary (from an earlier phone), tap **Restore from your account** instead, as in step 42.
37. Sign in: **More → Settings → Account and sync → Account → Sign in**. Enter your email and the password from step 14 and tap **Sign in**. On iPhone, tap the email field and pick the saved login above the keyboard to fill both; if it isn't offered, open the "Kira Makan" entry in your password manager, add the app's address (`https://<your-app>.vercel.app`) to it and try again. The row now shows "Signed in as …". The phone stays signed in; Supabase refreshes the session in the background, so you type the password about once per device. Signing in turns on sync and AI estimates.
38. Watch the first sync. The **Account and sync** card above the Account row reads **Backing up** with a count while the phone sends its diary to your account for the first time (a small diary shows **Syncing…** instead), then **Up to date**. Keep the app open until it does; if it closes first, it carries on next time. From then on the phone syncs by itself about 2 seconds after each change, when you open the app or come back to it, when it's back online, and every 5 minutes while it's open; **Sync now** on the card runs it straight away. If the card says "Sync isn't set up on the server", do steps 19 and 20, then tap **Try again**. "Sync is off in demo mode" means you're exploring sample data: sync starts once you leave demo and set up.
39. Leave **AI estimates** on **When needed** (the default and the cheapest): the AI runs only when the offline catalogue can't match everything you typed, and for photos. **Always** sends every typed meal and photo; **Off** keeps estimates on the phone.
40. Try a typed meal: tap **Log**, type something the catalogue may not know, such as `mee siput muar, kopi o kosong`, and tap **Estimate**. To see that the AI answered, open the Supabase dashboard → **Edge Functions → estimate** and look at its invocations or logs for a 200; the request also appears on the Anthropic Console's [Usage](https://platform.claude.com/usage) page.
41. Your diary lives on this phone, with a synced copy in your account; photos stay on the phone unless Google Drive is connected (Part 9); the backup file never holds them. Keep a file too: **More → Settings → Backups → Export now** saves the whole diary as one JSON file (no photos) to your downloads, so keep it somewhere off the phone. The Backups screen shows your account's sync state and when you last exported, and says so, once, quietly, when that is over 30 days. To use a file, tap **Choose a backup file** on that screen (or **Restore from a backup file** on the welcome screen of a fresh install): the app shows what's in it, then replaces everything on the device with it. On a device that syncs, that also replaces your account's copy and your other devices follow, so it asks you to type REPLACE and offers to export first. The app asks the browser to keep its storage once setup is done, but on iPhone, removing the Home Screen app also removes its data. What had synced comes back with **Restore from your account** (step 42); photos and changes that hadn't synced yet don't, so export first.

## Part 8 · A second device

42. On the laptop (or a new phone), open the production address; install it as in step 34 if you like. On the welcome screen tap **Restore from your account**, sign in with the same email and password, and keep the app open while it shows **Restoring your diary**. Today then opens on your diary with "Restored · … meals", and the two devices sync from then on.
    - Use **Restore from your account**, not **Get started**. A device that runs its own setup and then signs in holds a second diary, and its Settings card says "Your account already has a diary". Tap **Choose**: **Use the account's data** replaces that device's data with the account's, and **Keep this device's data** replaces the account's copy, with your other devices following on their next sync. The two diaries can't be merged, and the replaced data is gone, so export a backup first if both matter. **Not now** turns sync off on that device until you tap **Turn on sync**.
    - Theme and location permission are set per device. Everything else, settings included, syncs.
    - When both devices are open, one can lag the other by up to 5 minutes; **Sync now** catches it up.
    - **More → Settings → Delete everything** removes the data on that device only and signs it out. The copy in your account stays, and **Restore from your account** brings it back.
    - No account yet but you have a backup file? Use **Restore from a backup file** instead; sign in afterwards and, if the account is empty, the diary uploads.

### Testing locally against Supabase (optional)

To run the dev app against the deployed function, put `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY` in `.env.local`, delete the `VITE_ESTIMATE_URL` line, make sure `ALLOWED_ORIGIN` includes `http://localhost:5173` (step 29), restart `npm run dev` and sign in from Settings. With Supabase set, the app always sends a sign-in token, so even `/api/estimate` needs you signed in.

The dev app then syncs too, with the same account. Signing in on `localhost` with a diary set up there would make it the account's copy if the account is still empty, or ask which copy to keep. On `localhost`, use **Restore from your account**, or **Explore with sample data** (sample data never syncs).

### Deleting the copy in your account

The app never deletes the account's copy. To wipe it, run this in the **SQL Editor** with your email:

```sql
begin;
update public.sync_accounts set dataset = gen_random_uuid(), rev = 0, updated_at = now()
 where user_id = (select id from auth.users where email = '<you>');
delete from public.sync_rows where user_id = (select id from auth.users where email = '<you>');
commit;
```

The update goes first because it locks your account's sync record: it waits for a sync that's already sending, and holds back new ones until the delete is done, so no device's changes land in the middle.

The data on each device stays as it is. Their Settings cards then say "The copy in your account was deleted": **Upload this device's data** makes that device's diary the account's copy again, and **Turn off sync** keeps it on that device only.

### Updating later

- **Updating to the version with Cook a meal: redeploy the estimate function first, then push the app.** Run `npx supabase functions deploy estimate --no-verify-jwt --use-api` (step 31) and check it succeeds before the new app version goes to `main`.
    - Why this order: the new app sends two new kinds of request, for ingredient photos and for the cooked pot. A function deployed before them ignores the kind and reads the photo as a meal. You pay for that call, and the app refuses the answer because it doesn't name the kind, so no ingredient or pot photo is read until you redeploy. Meanwhile you can only type ingredients and set servings yourself.
    - Deploying early is safe: the new function answers the old app's meal estimates as before.
    - The same deploy raises the limit from 30 to 60 estimates an hour. `send-reminders` doesn't use that limit, so this change doesn't need step 60.
    - Then update the app on **both devices** before you log, delete or copy meals from a pot on either. The new version records on each item of a meal what it took from a pot, and the old one doesn't know that. Deleting such a meal on an old device gives the pot nothing back. **Log again** on an old device copies the record without taking servings, so deleting that copy on a new device would give the pot servings it never lent (never more than it was cooked with).
    - Unfinished dishes stay on the phone you're cooking on. They aren't synced and aren't in backups.
- **Updating to the version with Photo of a menu: the same order.** Redeploy the estimate function (step 31) before the new app version goes to `main`. Until then the app says "The estimator needs updating before it can read this." and the older function refuses the menu photo without charging for it.
- Whenever one update changes both the app and `supabase/functions/estimate`, deploy the function (step 31) before you push.
- Push to the production branch on GitHub (usually `main`): Vercel builds and deploys it. The installed app picks up the new version by itself; if it still looks old, close it fully and open it again (twice at most).
- Adding sync to a phone that already has a diary (installed before sync existed): do steps 19 and 20 first, then push the new build. The phone uploads its diary by itself the first time it opens the new version while signed in; watch for **Up to date** (step 38). Then restore the laptop (step 42).
- Changed the food catalogue in `src/data` or the server code in `supabase/functions/estimate`: repeat steps 30 and 31.
- Changed a Vercel environment variable: redeploy (Deployments → the latest one → **⋯ → Redeploy**). `VITE_` values are baked in at build time, so old builds keep the old values.
- Changed a Supabase secret: nothing else to do.
- Changed `supabase/functions/send-reminders`, `supabase/functions/_shared` or `supabase/functions/estimate/auth.ts`: repeat step 60 (and step 31 for the estimate function when `auth.ts` changed).
- `supabase/push.sql` changed: run it again (step 57), then step 59.
- To stop reminders for everyone: `select cron.unschedule('kira-makan-reminders');` in the SQL Editor (step 57 brings it back). Each phone can also turn its own off in Reminders.

## Part 9 · Google Drive for meal photos (optional)

Meal photos then go to a **Kira Makan photos** folder in your own Google Drive, and your other devices show them: a small preview in every list straight away, the full photo when you tap **Show full photo**. The app asks Google only for the `drive.file` permission, so it can see the files it creates and nothing else in your Drive. It uses no client secret and keeps no Google password: Google's own window asks you, and the access it gives lasts about an hour, in memory only.

43. Open https://console.cloud.google.com signed in with the Google account whose Drive should hold the photos. Project picker (top bar) → **New project** → name `Kira Makan` → **Create**, and select it.
44. **APIs & Services → Library** → search **Google Drive API** → **Enable**.
45. **Google Auth Platform → Branding** (older consoles: **APIs & Services → OAuth consent screen**) → **Get started**: App name `Kira Makan`, User support email (yours) → **Audience: External** → Contact information (your email) → agree → **Create**.
46. **Data access** (or **Scopes**) → **Add or remove scopes** → filter `drive.file` → tick `.../auth/drive.file` ("See, edit, create and delete only the specific Google Drive files you use with this app") → **Update** → **Save**. It is listed as a non-sensitive scope. Add no other scope.
47. **Audience** → **Test users** → **+ Add users** → your Google email (the account whose Drive holds the photos) → **Save**. Leave the publishing status on **Testing**: Google only enables **Publish app** once the Branding page has an app home page and a privacy policy on a verified domain, which a personal app doesn't need. In Testing, the first connect may show "Google hasn't verified this app" (tap **Continue**), and Google may ask you to approve again about once a week; the app just waits for that tap, and uploads carry on after it. Only accounts on the Test users list can connect.
48. **Clients** (or **Credentials → Create credentials → OAuth client ID**) → **Create client** → Application type **Web application**, name `Kira Makan web`. **Authorized JavaScript origins**: `https://kira-makan.vercel.app` (your production address from step 24, no trailing slash), `http://localhost:5173` and `http://localhost`. No redirect URIs. **Create**, and copy the **Client ID** (it ends in `.apps.googleusercontent.com`). The client secret is never used: don't copy it anywhere.
49. Vercel → your project → **Settings → Environment Variables** → add `VITE_GOOGLE_CLIENT_ID` with the client ID, for **Production, Preview and Development** → **Save** → **Deployments → the latest → ⋯ → Redeploy** (`VITE_` values are baked in at build time).
50. On your PC: add `VITE_GOOGLE_CLIENT_ID=<the client ID>` to `.env.local` and restart `npm run dev`. Use the same client ID as production, so the app on `localhost` sees the same photos.
51. On the phone: open the app (it updates by itself; close and reopen if it looks old) → **More → Settings → Photos → Connect Google Drive → Continue with Google** → pick the account from step 43 → **Allow** (tick Google Drive if Google shows a box). The card shows **Uploading photos**, then **Up to date**; photos already on the phone upload while the app is open. Google asks again about once an hour: when you add a photo, a Google window may open and close by itself, and if photos wait, the card says **Needs you** with **Continue**.
52. On the laptop: same as step 51 with the same Google account. Open a meal photographed on the phone and tap **Show full photo**. In Google Drive, **My Drive → Kira Makan photos** holds the files. Deleting a meal moves its photo to Drive's trash about a minute later; **Delete everything** never touches Drive.

## Part 10 · Reminders on the phone (optional)

The installed app can then show a few gentle reminders as notifications: a quick check each morning when yesterday isn't confirmed, a nudge when a usual meal is hours late (from 14 complete days), the weekly review on Sunday night and a new target suggestion. Nothing goes during quiet hours, after a **Going to sleep** tap, or more than once an hour. A scheduled job in your Supabase database (pg_cron) calls the `send-reminders` Edge Function every 5 minutes while any device has reminders on; the function decides what is due and sends it through the browser's own push service (Google's, for Chrome on Android) with your VAPID keys. It only ever sends to the push services of Google, Mozilla, Microsoft and Apple; a subscription for any other address is refused. Each device turns notifications on for itself; what to send syncs.

53. Make the keys. In the repo folder:

    ```
    npm run push:keys -- --subject https://kira-makan.vercel.app
    ```

    Use your production address from step 24 as the subject. It prints three blocks: the public key for the app, the four Supabase secrets, and one SQL line. Keep the whole output in your password manager as "Kira Makan reminder keys". Run it once: new keys mean every device turns reminders on again (the app does that by itself at its next start), and nothing is written to disk.

54. Put block 2 in `supabase/.env.secrets` (the file from step 29; if you deleted it, create it again with just these four lines, since `secrets set` only adds or updates the names in the file):

    ```
    VAPID_PUBLIC_KEY=B...
    VAPID_PRIVATE_KEY=...
    VAPID_SUBJECT=https://kira-makan.vercel.app
    CRON_SECRET=...
    ```

    Then push it and check the names are there:

    ```
    npx supabase secrets set --env-file supabase/.env.secrets
    npx supabase secrets list
    ```

    The list now shows `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` and `CRON_SECRET` as well. The private key and the cron secret never go anywhere else. Then delete `supabase/.env.secrets` again: the values now live in Supabase and your password manager.

55. Vercel → your project → **Settings → Environment Variables** → add `VITE_VAPID_PUBLIC_KEY` with the public key from block 1, for **Production, Preview and Development** → **Save** → **Deployments → the latest → ⋯ → Redeploy**. It is public by design: it names your server to the push service.

56. On your PC: add `VITE_VAPID_PUBLIC_KEY=B...` (the same key) to `.env.local` and restart `npm run dev`. The dev server has no service worker, so its Reminders screen says "Reminders work in the built app"; `npm run build` then `npm run preview` runs them on `http://localhost:4173`.

57. Create the reminder storage and the job. **SQL Editor → New query** → paste the whole of `supabase/push.sql` → **Run** (after steps 19 and 20). It turns on the `pg_cron` and `pg_net` extensions, creates the `push_subscriptions` and `push_log` tables, the functions the app and the job call, and the `kira-makan-reminders` job. Like `sync.sql` it's safe to run again; confirm if the editor warns about `drop policy if exists`. "permission denied to create extension" → **Database → Extensions** (or **Integrations → Cron**), enable `pg_cron` and `pg_net`, then run it again.

58. Tell the job where the function is. **New query** → paste block 3 from step 53 (`select public.push_configure('https://<project-ref>.supabase.co/functions/v1/send-reminders', '<CRON_SECRET>');`, with your ref and the cron secret) → **Run**. It answers "Reminders configured. The job calls the function every 5 minutes." Then delete that query from the editor: it holds the secret, which now lives in Supabase's Vault.

59. Check it. **New query** → paste the whole of `supabase/push-selftest.sql` → **Run**. A success message means every check passed; it rolls everything back. A failed check stops with its name, such as `push_configure has run (the cron secret)`: repeat the step it points to. "Sign in to sync" means there's no user yet: do step 14 first.

60. Deploy the function:

    ```
    npx supabase functions deploy send-reminders --no-verify-jwt --use-api
    ```

61. Check it's guarding the door (PowerShell `curl.exe`, Git Bash `curl`):

    ```
    curl.exe -i -X POST https://abcdefghijklmnopqrst.supabase.co/functions/v1/send-reminders
    ```

    Expect `401` and `{"code":"notSignedIn"}`. With the secret, the job's own call runs: add `-H "X-Cron-Secret: <CRON_SECRET>"` and expect `200` and `{"ok":true,"users":0,…}` (no device has reminders on yet).

62. On the phone: open the app (it updates by itself; close and reopen if it looks old) → **More → Settings → Reminders → Turn on → Turn on reminders** → Chrome asks → **Allow**. The card says **On for this device**.

63. Tap **Send a test notification**. "Test notification" arrives within a few seconds; tapping it opens Reminders.

64. Pick the check-in time and quiet hours on the same screen; gap nudges switch on by themselves after 14 complete days. On Android, keep Kira Makan's notifications allowed (long-press the app icon › **App info › Notifications**) and its battery setting on **Optimised** or **Unrestricted**: Android's battery saving (Doze) can still hold a reminder back by a few minutes. A laptop can turn reminders on too, in Chrome; they arrive while Chrome is running.

---

## Troubleshooting

Where the app says "estimates stay offline", it fell back to the catalogue and nothing was lost. Wherever sync is stuck, entries wait on the phone and nothing is lost either. Browser errors are in the developer tools console (on a PC, F12) or the Network tab.

| Symptom | Likely cause | Fix |
|---|---|---|
| Estimates stay offline and Settings says "Until you sign in, estimates stay offline." | Not signed in on this phone | Step 37. |
| Function answers **401** `notSignedIn` | No token, or the session expired and couldn't refresh | Sign out and in again in Settings. |
| **401** "Invalid JWT" or "Missing authorization header" | The platform's JWT check is on | Redeploy with `--no-verify-jwt` (step 31). |
| Function answers **403** `forbidden` | Your email isn't on `ALLOWED_EMAILS` | Fix the spelling and repeat step 29; no redeploy needed. |
| Console shows a **CORS** error, or the request has no response | The app's origin isn't on `ALLOWED_ORIGIN` | Add the exact origin from the address bar (`https://…`, no trailing slash), repeat step 29. Preview addresses need their own entry or a `*` pattern. |
| Console says "Refused to connect … Content Security Policy" | The app calls a host outside `https://*.supabase.co` (a Supabase custom domain, or `VITE_ESTIMATE_URL` pointing elsewhere) | Add that origin to `connect-src` in `vercel.json` and push. |
| Console says the Vercel feedback script was blocked (preview deployments only) | The Content-Security-Policy blocks Vercel's preview toolbar | Harmless; production deployments don't load it. |
| Function answers **500** `upstream`, or **429** | Anthropic key missing or wrong, credit used up, spend limit reached, or more than 60 estimates in an hour (meals and cooking photos together) | Supabase → Edge Functions → estimate → logs; Anthropic Console Billing and Usage; `npx supabase secrets list` shows `ANTHROPIC_API_KEY`. A 429 from the hourly limit clears by itself: its `Retry-After` header says in how many seconds. |
| Cooking photos aren't read although the function's logs show 200, or the app says the estimator needs updating | The deployed estimate function is older than the app: it read the cooking photo as a meal | Redeploy it (step 31), then try the photo again. |
| Function answers **503** `upstream` | The function couldn't check the sign-in with Supabase Auth | Try again in a minute. |
| "Wrong email or password." | A typo in either, or the email isn't a user. Supabase gives the same answer for both, so it doesn't reveal who has an account | Fill both from your password manager (step 37), or tap the eye icon to check the password. The email must match the user in **Authentication → Users** exactly. |
| Lost the password | The app has no "forgot password" flow. Don't use **Send password recovery** in the dashboard: its email link opens Safari, and the app ignores it. Don't delete the user either: Supabase refuses while the user has a synced copy, because the copy belongs to that user | Set a new password in place. Generate one in your password manager (20 to 64 characters), then run this in the **SQL Editor** with your values: `update auth.users set encrypted_password = extensions.crypt('<new>', extensions.gen_salt('bf')) where email = '<you>';` Delete that query from the editor afterwards so the password isn't kept there, and update the saved login. Your diary and its synced copy stay as they are; sign in with the new password wherever the app asks. If it's refused, check the email in the query matches the user in **Authentication → Users** exactly. |
| "This account isn't confirmed yet." | The user was created without **Auto Confirm User** | Delete the user in **Authentication → Users** and repeat step 14 with the box ticked. (An unconfirmed user never signed in, so it has no synced copy to lose.) |
| "Too many tries. Wait a few minutes and try again." | Too many sign-ins from your connection for Supabase's token limit (step 18) | Wait 5 minutes, then fill the password from your password manager rather than typing it. |
| "Email sign-in is turned off for this app." | The Email provider is disabled | Step 15. |
| "That email can't sign in to this app." | The user is banned in Supabase | In **Authentication → Users**, unban the user. Don't delete it: the synced copy belongs to it, and Supabase refuses. |
| Settings says "Sync isn't set up on the server" | `supabase/sync.sql` hasn't run in this project, or ran in another one | Steps 19 and 20 in the project whose URL is in `VITE_SUPABASE_URL`, then **Try again** on the card. |
| Settings says "Can't reach your account" | No connection to Supabase, Supabase is having trouble, or the project is paused (below) | Nothing to do: the app keeps trying, sooner when the phone comes back online or you reopen it. **Try again** runs it now. |
| Settings says "Your account refused the last sync" | Supabase answered but refused the whole sync (a database error), or something between the app and Supabase answered instead | The entries stay on the device and the app keeps trying. In the Supabase dashboard open **Logs** and look at the API Gateway and Postgres logs around that time for the `sync_push` or `sync_pull` error. If `supabase/sync.sql` has changed since you ran it, do steps 19 and 20 again. **Try again** on the card runs it now. |
| Settings says "Sync stopped on a problem" | Something other than your account stopped the sync: a problem on the device or on the way to Supabase, or another device linking to the account at the same moment | Usually nothing: the entries stay on the device and the app keeps trying. **Try again** on the card runs it now. If another device was linking, the next try asks which copy to keep (see "Your account already has a diary" below). If it stays for more than a day, export a backup (**More → Export → Full backup**) and check Supabase → **Logs** for errors from the `sync_` functions. |
| Settings says "Sign in again to keep syncing" | You're signed in on this device, but Supabase refused its session (for example after the project's JWT signing keys changed) | **Try again** first. If it stays, **Sign out** on the card, then sign in again (step 37); nothing waiting is lost. |
| Backups says "That's not a Kira Makan backup" or "Part of this file is damaged" | The file isn't one Export now made, or it was edited or cut short | Pick a `kira-makan-backup-YYYY-MM-DD.json` saved by the app. Nothing changes when a file is refused. |
| Restore says "Couldn't reach your account" | A restore on a device that syncs replaces the account's copy too, so it syncs first and stops if it can't | Get online, then **Try again**. Nothing was changed. |
| Restore says "Sync needs you first" | The sync catch-up ended in a state that needs you (sign-in refused, a different account, the account copy was deleted elsewhere, or a copy still to choose). Being online doesn't fix it | Tap **Open Settings**, sign in or sort out the account there, then choose the file again. Nothing was changed. |
| The Restore button is greyed out on Backups | Sync is copying the diary, or the card says **Needs you** | Wait for it to finish, or fix what the card says in **More → Settings**, then come back. |
| Restore says "Your diary is still uploading" | Another device is part way through its first upload to the account | Keep that device open until its card says **Up to date** (step 38), then tap **Try again**. |
| Settings says "Your account already has a diary" | This device ran its own setup before it first synced | Step 42: **Choose**, after exporting a backup if both copies matter. |
| Settings says "This device syncs with another account" | You signed in with a different account from the one this device syncs with | **Switch to this account**, or **Sign out** and sign in with the other one. |
| Settings says "The copy in your account was deleted" | The account's copy was wiped ("Deleting the copy in your account") | **Upload this device's data**, or **Turn off sync**. |
| Settings says "… couldn't sync" under the card | The server refused those entries (for example one larger than 256 KB) | They stay on the phone and are tried again the next time the app starts. |
| Sign-in, sync and AI estimates stop after a quiet week or two | Supabase pauses free-plan projects after a stretch without activity | Open the Supabase dashboard and restore the project. Meanwhile the rest of the app works and sync waits, with everything kept on the phone; it catches up once the project is back. Using the app every day keeps the project awake. |
| A deep link such as `/diary` shows Vercel's 404 page | `vercel.json` isn't at the repo root, or the Root Directory points elsewhere | Step 23; check `vercel.json` is in the deployed commit. |
| The app looks old after a deploy | The service worker serves the previous version until it has fetched the new one | Close the app fully and reopen it, up to twice. In a desktop browser, a reload does the same. |
| Data missing on iPhone | Data entered in a Safari tab, private browsing, or the Home Screen app was removed | Use the Home Screen app only (step 35), and keep regular backups (step 41). If the phone was signed in, **Restore from your account** on the welcome screen brings back what had synced (step 42). |
| `npx` refuses to run in PowerShell | Script execution policy | Use Git Bash, or `npx.cmd`. |
| The Vercel build fails on the Node version | The project's Node.js version is older than Vite needs | Project **Settings → Build and Deployment → Node.js Version** (if the label differs, look for **Node.js Version** under **General**): pick 22.x or newer (24.x matches local development), then redeploy. |
| `npx supabase link` or `deploy` says you're not logged in or lack access | Logged in to another Supabase account, or the ref is wrong | Repeat steps 27 and 28 with the ref from the dashboard address bar. |
| "The Google window didn't open." | Pop-ups blocked for the app | Android Chrome: **⋮ → Settings → Site settings → Pop-ups and redirects**, allow the app's address; desktop Chrome: the blocked-pop-up icon in the address bar → **Always allow**. Then **Continue** again. |
| Google says "Error 400: origin_mismatch" or "not a valid origin for the client" | The address isn't in Authorized JavaScript origins | Add the exact origin from the address bar (scheme, host, port; no path or trailing slash) in step 48. Google can take 5 minutes or more to apply it. Preview deployments need their own entries. |
| "Error 403: access_denied" or "has not completed the Google verification process" | The Google account you picked isn't on the Test users list | Step 47: add that exact account under **Audience → Test users**, then tap **Continue** again. |
| "Google Drive wasn't connected." / "Tick Google Drive on Google's screen, then try again." | Access was declined, or the Drive box was left unticked | Connect again and allow Drive. |
| The Photos card says **Needs you** · "Google asks again about once an hour" | Google's access lasts about an hour and the app keeps none on the device | Tap **Continue**. Expected. |
| "Can't reach Google Drive" | Offline, or Google is having trouble | Nothing to do: it retries; **Try again** runs it now. |
| "Your Google Drive is full" | No space left in the account | Free up space or add storage, then **Try again**. |
| "Couldn't find this photo in your Google Drive…" | The file was deleted in Drive, this device is connected to another Google account, or a build with another client ID uploaded it | Connect with the same account on both devices, with the same `VITE_GOOGLE_CLIENT_ID` (step 50). |
| No **Photos** card under Settings, only Keep photos | `VITE_GOOGLE_CLIENT_ID` missing or mistyped, or not redeployed | Step 49. |
| Console says "Refused to load the script 'https://accounts.google.com/gsi/client'" or "Refused to connect … googleapis.com" | `vercel.json` without the Drive CSP | Push the current `vercel.json` and redeploy. (A blocked `accounts.google.com/gsi/style` line is harmless.) |
| Want to remove the app's access completely | **Disconnect** only forgets Drive on that device | https://myaccount.google.com/connections → Kira Makan → **Delete all connections**. Photos already in Drive stay there. |
| Reminders card says "Reminders aren't set up on the server" | `supabase/push.sql` hasn't run in this project | Steps 57–59, then **Try again** on the card. |
| Test toast says "Reminders aren't set up on the server yet." | The function isn't deployed, or its VAPID secrets are missing | Step 60 (function missing) or step 54 (secrets missing). |
| Test toast says the app and the server "use different reminder keys" | `VITE_VAPID_PUBLIC_KEY` on Vercel and `VAPID_PUBLIC_KEY` in Supabase differ | Steps 54 and 55 must use the same public key from step 53. Redeploy on Vercel, open the app, then **Set up again** (or **Turn off** and **Turn on**). |
| Reminders card says "Notifications are blocked" | Notifications for the app were turned off in Android, or **Block** was tapped | Long-press the app icon › **App info › Notifications** › allow, then open Reminders again. |
| Settings › Reminders says "Not available in this version" | `VITE_VAPID_PUBLIC_KEY` missing or mistyped, or not redeployed | Step 55. |
| The test arrives but reminders never do | The job isn't calling the function: `push_configure` never ran, or its secret differs from `CRON_SECRET` | Step 58. Then, in the SQL Editor, `select * from cron.job_run_details order by start_time desc limit 5;` and `select * from net._http_response order by created desc limit 5;`: a 401 there means the secret in Vault differs from `CRON_SECRET`, so repeat step 58. Reminders also wait for something to be due: the check-in from 10am when yesterday isn't confirmed, gap nudges after 14 complete days. |
| Reminders card says "This browser's notifications can't be used" | The browser's push service isn't one the server sends to | Open Kira Makan in Chrome (on Android, the one you installed it from), Edge, Firefox or Safari, and turn reminders on there. **Turn off** clears the card. |
| Reminders card says "Reminders aren't reaching this device" | The last few sends failed (the push service refused them) | **Set up again** on the card. |
| Nothing arrives on a PC with the app open | Chrome must be running and allowed to show notifications | Allow notifications for the app's address in Chrome and in the system's notification settings. |
| A reminder comes a few minutes late | Android's battery saving (Doze) holds notifications back | Expected. Set Kira Makan's battery use to **Optimised** or **Unrestricted** (step 64). |
| No reminders for days, and sign-in and sync stop too | The free Supabase project was paused | Restore it in the dashboard; reminders pick up on the next run. |

## Costs

**Google Drive**: photos use your Drive storage, about 250 KB each (roughly 270 MB a year at 3 a day). The Drive API itself is free.

**Reminders**: the job runs every 5 minutes but calls the function only while a device has reminders on, about 8,700 calls a month, under 2% of the free plan's 500,000 Edge Function invocations. pg_cron and pg_net are included; each run is logged for a few hours (pg_net) or a week (`push_tick` cleans `cron.job_run_details`). Push delivery through Google's FCM is free. The job may not count as activity for the free plan's pause.

**Vercel and Supabase**: the free plans cover one person comfortably (static hosting; a few Edge Function calls a day; one auth user; a synced diary of a few thousand rows, a few megabytes of database). Supabase pauses free projects that go unused for a while; restoring one from the dashboard takes a click, and sync waits meanwhile with nothing lost.

**Claude API** (`claude-sonnet-5-5`: US$2 per million input tokens, US$10 per million output tokens — about half of Opus 5.5):

- Each estimate sends a compact listing of the food catalogue (about 20,000 characters) plus your meal, about **13,000 input tokens** in all (about 16,000 with a photo). Typed meals are read at low effort and get back a small structured answer. Photos are read at medium effort: the model first writes what each item on the plate is, then its weight, so the answer is about 600 tokens.
- Measured on real calls: **about US$0.03 for a typed meal** (`nasi goreng kampung, teh o ais limau`) and **about US$0.04 for a plate photo** (nine home-cooked plates and snacks, 2–9 seconds each).
- The prompt is deliberately not cached: a cache write costs 25% more and only pays off if the next estimate comes within 5 minutes, which rarely happens with meals hours apart. (With caching, the same call measured about US$0.043.)
- With **When needed**, the AI runs only for meals the offline catalogue can't fully match, so a typical day is 0–3 calls: roughly US$0–2.50 a month. **Always** with 4 meals a day is about 120 calls, roughly US$3 a month.
- The model is set in one place, `ESTIMATE_MODEL` in `supabase/functions/estimate/core.ts`. Change it there and redeploy the function (step 31) if you ever want a different one.
- Cook a meal takes one call for each ingredient photo and one for the pot photo, so a dish photographed ingredient by ingredient can take a dozen. These calls don't send the food catalogue. Their cost hasn't been measured yet: check the Usage page after your first few cooks.
- The spend limit from step 3 (US$10 a month) is the real cap. The function also stops one user at 60 estimates an hour (every kind counts), but that guard lives in the function's memory and resets when Supabase restarts it.
- Your actual usage is on the Anthropic Console's [Usage](https://platform.claude.com/usage) page, and spend on the [Billing](https://platform.claude.com/settings/billing) page.

## What's public and what's secret

| Value | Where it lives | Public? |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_KEY` | Vercel environment variables, baked into the app | Yes, by design |
| `ANTHROPIC_API_KEY` | Supabase secrets, and `.env.local` on your PC | No: never in Vercel, a `VITE_` variable or Git |
| `ALLOWED_EMAILS`, `ALLOWED_ORIGIN` | Supabase secrets | Not secret, but only you set them |
| `VITE_GOOGLE_CLIENT_ID` | Vercel environment variables, `.env.local` | Yes, by design (the client secret is never used) |
| `VITE_VAPID_PUBLIC_KEY` | Vercel environment variables, `.env.local` | Yes, by design |
| `VAPID_PRIVATE_KEY`, `CRON_SECRET` | Supabase secrets (the cron secret also in Vault, through `push_configure`) | No: never in Vercel, a `VITE_` variable or Git |
| `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` | Supabase secrets | Not secret |
| Push subscriptions | `push_subscriptions` in your Supabase database: each device's push address and keys | No. Through the app only your account reads them |
| Your diary, weights, goals, Places and settings | IndexedDB on the phone and, once you sign in, the synced copy in your Supabase database (`sync_rows`) | No. Through the app only your account can read the copy. You, and anyone you give access to the Supabase project, can see it in the dashboard. The meal text and portion hints also go to the AI for an estimate |
| Your photos | IndexedDB on each device; once connected, the "Kira Makan photos" folder in your Google Drive (the app can see only the files it created there); a small preview (about 10 KB) of each uploaded photo syncs with its meal through Supabase | No. A photo also goes to the AI when it's sent for an estimate |
