# Switching on form reading and Drive folders (platform owner, once)

Both keys go into Supabase as Edge Function secrets. Never paste a key into a chat, a file or the repo.
Supabase: https://supabase.com/dashboard/project/aodhxpfixhxlmhqjzmvy/functions/secrets

## 1. Claude API key (form reading)
1. Sign in at https://platform.claude.com (a Claude Console account, separate from claude.ai) and add some prepaid credit under Billing.
2. Open API keys, press Create key, name it "tarcKeeper reader", and copy it.
3. In Supabase secrets, add: name `ANTHROPIC_API_KEY`, value = the key. Save.
Reading uses Claude Opus 5.6. The API keeps requests for up to 30 days for safety checks, so clinics must agree to form photos being read this way.

## 2. Google service account (Drive folders)
1. At https://console.cloud.google.com, signed in as the TARC account, create a project "tarcKeeper".
2. APIs & Services > Library > enable "Google Drive API".
3. IAM & Admin > Service accounts > Create: name "tarckeeper-drive", no roles. Open it > Keys > Add key > JSON. A file downloads.
   If Google says key creation is disabled, an organisation policy blocks it: IAM & Admin > Organization policies > "Disable service account key creation" > turn it off for this project, or make the project under a personal Gmail with no organisation.
4. In Supabase secrets, add: name `GOOGLE_SA_JSON`, value = the whole contents of that file. Save, then delete the downloaded file.
5. Each clinic owner then follows the guided page at https://somtoby.github.io/tarckeeper/#drive-setup
