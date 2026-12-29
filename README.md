# Meta Lead Ads to CRM

Moves every Facebook and Instagram lead into a CRM within seconds, alerts a salesperson on Telegram, and lets staff chat with the lead on WhatsApp, Telegram or Instagram from the CRM.

```
Meta lead form -> meta-webhook -> jobs table -> fetch lead -> leads table -> Telegram alert
                                      ^
    every minute: process-jobs (retries)      every 15 min: reconcile (compares Meta with the CRM)

CRM page -> send-message -> WhatsApp, Telegram or Instagram -> lead
CRM page <- messages table <- meta-webhook or telegram-webhook <- lead's reply
```

| Need | How it is met | Where |
|---|---|---|
| No lead lost | The signal is saved before Meta gets its 200. If saving fails, Meta gets a 500 and sends it again | `meta-webhook/handler.ts` |
| No duplicates | `leadgen_id` is unique in the database, for both leads and jobs | `001_schema.sql` |
| Retries | 8 retries over about 11 hours, then the job is marked dead and staff get a Telegram message | `_shared/jobs.ts` |
| Failure log | One row for every failed try, shown on the Health tab | `job_failures` |
| Missed leads | Every 15 minutes, leads in Meta are compared with the CRM and missing ones are queued. If the check itself fails, staff get a Telegram message | `reconcile/handler.ts` |
| Clean data | +91 phone, IST time, Stage = New. The original phone text is kept too | `_shared/clean.ts` |
| WhatsApp replies | Template first, then free text for 24 hours after the lead's last message | `send-message/handler.ts` |
| Telegram chats | The lead shares their own number with the bot, which links the chat to the lead | `telegram-webhook/handler.ts` |
| Instagram chats | Staff link the chat to the lead, because Instagram gives no phone number | `meta-webhook/instagram.ts` |
| Channel rules | What may be sent and when, one block per channel | `_shared/channels.ts` |
| Access | Meta signature on Meta webhooks, a secret header on the Telegram webhook, a secret on scheduled jobs, staff login and row-level security on the CRM | |

## Known limits

- Lead capture and Telegram alerts are live. WhatsApp chat receives real messages, but Meta blocks sending until the business is verified and its payment method is fixed. The Telegram and Instagram chats are tested against simulated services only.
- An alert can arrive twice if the system crashes in the moment between sending it and recording that. The lead itself can't be duplicated.
- One person who submits two forms gets two rows, and the second is marked "Repeat". They may be asking about two flats.
- A number that can't be real is saved with an empty phone and a "Check number" tag, so the lead is still kept.
- The Instagram token lasts 60 days and must be refreshed by hand (SETUP.md, step 7).
- The Telegram bot's own automatic answers are not shown in the CRM chat.

## Tests

`DB=postgres://user:pass@localhost/throwaway tests/run.sh` runs the real functions against a real Postgres. It erases that database. Only Meta, Instagram, Telegram and Supabase Auth are faked. Leads are tested in `flow.test.ts`, chats in `channels.test.ts`.

Setup steps are in [SETUP.md](SETUP.md).
