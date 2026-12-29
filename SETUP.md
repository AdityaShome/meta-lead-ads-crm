# Setup

Keep all secrets in `.env` and Supabase. Never put them in Git, the video or an email.

## 1. Meta: Page, form and app
1. With your existing Facebook account, create a Page for the business.
2. In Meta Business Suite > Instant Forms, create a form: full name, phone, budget, preferred location. Use the word "budget" in one question and "location" in the other, because the code finds them by those words. Note the form ID.
3. At developers.facebook.com, create an app. Add **Webhooks** and **WhatsApp**.
4. In App settings > Basic, copy the App Secret and add a privacy policy URL.
5. Get a **long-lived Page access token** with: `leads_retrieval`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement`, and also `ads_management` and `pages_manage_ads`. The assessment PDF doesn't list the last two. Meta's webhook guide asks for `ads_management`, and without `pages_manage_ads` Meta refuses to list the Page's forms (error #200), which breaks the missed-lead check.
6. Check the token in Meta's Access Token Debugger: right Page, right permissions, and it doesn't expire in a few hours.

## 2. Telegram
1. Message @BotFather, create a bot, copy its token.
2. Send your bot any message, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `chat.id`.

## 3. Supabase
1. Create a project. In Authentication, turn off new sign-ups.
2. In the SQL editor, run `001_schema.sql`, then `003_channels.sql`.
3. Run this with your own values. `cron_secret` must equal `CRON_SECRET` in `.env`:
   ```sql
   select vault.create_secret('https://YOUR-PROJECT.supabase.co', 'project_url');
   select vault.create_secret('YOUR-CRON-SECRET', 'cron_secret');
   ```
4. Copy `.env.example` to `.env` and fill it in (WhatsApp values come from step 5). Then:
   ```
   npx supabase login
   npx supabase link --project-ref YOUR-PROJECT
   npx supabase secrets set --env-file .env
   npx supabase functions deploy --use-api
   ```
5. Run `002_schedule.sql` in the SQL editor.
6. In Authentication > Users, add yourself. Then run:
   ```sql
   insert into staff select id, 'Aditya' from auth.users where email = 'YOUR-EMAIL';
   ```

## 4. Connect lead signals
1. App > Webhooks > **Page**. Callback URL: `https://YOUR-PROJECT.supabase.co/functions/v1/meta-webhook`. Verify token: your `META_VERIFY_TOKEN`. Subscribe to `leadgen`.
2. Subscribe the Page to the app (it should answer `success: true`):
   ```
   curl -X POST "https://graph.facebook.com/v27.0/PAGE_ID/subscribed_apps?subscribed_fields=leadgen" -H "Authorization: Bearer PAGE_TOKEN"
   ```
3. Switch the app to **Live**.
4. In the Lead Ads Testing Tool, pick the Page and form and click Create lead.

The tool may fill in dummy text instead of a phone number. That lead is saved with a "Check number" tag. To show the +91 format with a real test lead, delete the old test lead, then create one with your own values through Meta's test lead API:
```
curl -X POST "https://graph.facebook.com/v27.0/FORM_ID/test_leads" -H "Authorization: Bearer PAGE_TOKEN" \
  -F "field_data=[{'name':'full_name','values':['Asha Rao']},{'name':'phone_number','values':['09876543210']}]"
```
Use your own WhatsApp number, and add the budget and location fields with their exact names from the form.

## 5. WhatsApp
1. App > WhatsApp > API Setup: copy the test number's **Phone number ID**. Under "To", add and verify your own number.
2. Create a permanent System User token with `whatsapp_business_messaging` and `whatsapp_business_management`. The token on the setup page expires quickly.
3. WhatsApp > Configuration: use the same callback URL and verify token, and subscribe to `messages`.
4. Put the values in `.env`, then run `npx supabase secrets set --env-file .env` again.

## 6. Telegram chats with leads (optional)
1. Make a **second** bot with @BotFather. The alerts bot must stay separate, because a bot with a webhook can no longer use `getUpdates`.
2. Put `TELEGRAM_LEADS_BOT_TOKEN` and `TELEGRAM_LEADS_WEBHOOK_SECRET` in `.env`, set the secrets again and deploy the functions.
3. Register the webhook (it should answer `"ok":true`):
   ```
   set -a; source .env; set +a
   curl "https://api.telegram.org/bot$TELEGRAM_LEADS_BOT_TOKEN/setWebhook" \
     --data-urlencode "url=https://YOUR-PROJECT.supabase.co/functions/v1/telegram-webhook" \
     --data-urlencode "secret_token=$TELEGRAM_LEADS_WEBHOOK_SECRET" \
     --data-urlencode 'allowed_updates=["message"]'
   ```
4. Put `https://t.me/YOUR_BOT` on the form's thank-you screen.
5. Test: open the bot from a Telegram account whose number is on a lead, tap Start, then "Share my phone number". The chat appears under that lead.

If messages don't arrive, open `https://api.telegram.org/bot<TOKEN>/getWebhookInfo` and read `last_error_message`.

## 7. Instagram chats with leads (optional)
1. Use an Instagram professional account. In the Meta app, add **Instagram** with Instagram Login, connect the account and generate a token with `instagram_business_basic` and `instagram_business_manage_messages`.
2. Get the account ID. Use `user_id` from the answer, not `id`:
   ```
   curl "https://graph.instagram.com/v27.0/me?fields=user_id,username" -H "Authorization: Bearer IG_TOKEN"
   ```
3. Put `IG_ACCOUNT_ID` and `IG_TOKEN` in `.env`, set the secrets again and deploy.
4. In the app's Instagram webhook settings, use the same callback URL and verify token as step 4, and subscribe to `messages`. Then subscribe the account:
   ```
   curl -X POST "https://graph.instagram.com/v27.0/IG_ACCOUNT_ID/subscribed_apps?subscribed_fields=messages" -H "Authorization: Bearer IG_TOKEN"
   ```
5. The app must be Live. Until Meta approves it for wider access, test with an Instagram account that has a role on the app.
6. Put `https://ig.me/m/YOUR_USERNAME` on the thank-you screen, or send the account a message yourself. The chat appears under "Chats not linked to a lead". Open it and choose the lead.

If signals are refused with 401 "Bad signature", copy the Instagram app secret from the Instagram settings of the app into `IG_APP_SECRET`. Meta's docs only say "App Secret", so the code accepts either one.

Refresh the token before its 60 days are over, then set the secret again:
```
curl "https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=IG_TOKEN"
```

## 8. CRM page
Copy `web/config.example.js` to `web/config.js` and add the project URL and **publishable** key (never the secret key). Then:
```
npx serve web
```

## 9. Video plan (3 to 5 minutes)
1. **New lead.** Show the CRM. Click Create lead in the testing tool. Show the new row, the Telegram alert and the tool's status.
2. **Duplicate.** Run `export WEBHOOK_URL=...`, then `scripts/simulate-signal.sh LEADGEN_ID FORM_ID` with a lead already in the CRM. No new row and no new alert.
3. **Missed lead.** In Supabase's table editor, delete the row of a lead that still exists in Meta. Run `select call_function('reconcile');` in the SQL editor, or wait up to 15 minutes. The lead comes back.
4. **Failure and retry.** Run `scripts/demo-token.sh break`. In the testing tool, click Delete lead, then Create lead. The Health tab shows the error. Run `scripts/demo-token.sh restore`, then click Retry now. The lead arrives.

Say out loud that the re-sent signal, the deleted row and the wrong token are done on purpose. Don't show `.env` or the Supabase secrets page.
