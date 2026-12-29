# Replying to leads from the CRM

Staff open a lead in the CRM, send a message, and see the lead's answers in the same chat. The channel can be WhatsApp, Telegram or Instagram.

## Status of each channel

| Channel | In the code now | Can the firm message first? | How a lead is matched |
|---|---|---|---|
| WhatsApp | Yes | Yes, with an approved template | Phone number from the form |
| Telegram | Yes | No, the lead must start the bot | Lead shares their phone number with the bot |
| Instagram | Yes | No, the lead must message first | Staff link the chat to the lead, because Instagram gives no phone number |

Telegram already sends alerts to the salesperson. That is separate from chatting with leads, and uses a different bot.

## The same flow for every channel

```
CRM page -> send function -> channel API -> lead
CRM page <- messages table <- webhook <- lead's reply
```

1. Staff write a reply and click Send.
2. The server checks the staff login and whether this channel allows a message right now.
3. The message is saved first, then sent.
4. The result is saved. A failed message shows the reason and a Retry button.
5. The lead's reply arrives by webhook, is matched to the lead, and appears in the chat.

Rules for every channel:
- A double click sends one message.
- The same incoming message is saved only once.
- Failed messages are not resent automatically, because the lead could get them twice.
- Tokens stay in Supabase secrets, never in Git or the browser.

## How a chat starts

**WhatsApp:** staff send the approved template. When the lead answers, free text opens.

**Telegram:**
1. The form's thank-you screen links to `https://t.me/YOUR_BOT`. (The screen has one link, so choose Telegram or Instagram per form.)
2. The lead taps Start, and the bot shows a "Share my phone number" button.
3. The bot checks that the shared contact belongs to the sender, then matches the number to the lead. If the number is different from the one on the form, staff link the chat by hand.
4. The CRM saves the chat ID and staff can reply.

**Instagram:**
1. The form's thank-you screen links to `https://ig.me/m/YOUR_USERNAME`.
2. The lead sends the first message.
3. The chat appears in the CRM under "Chats not linked to a lead", and staff link it to the right lead.

## When staff can reply

| Channel | Free text allowed | After that |
|---|---|---|
| WhatsApp | 24 hours after the lead's last message | Approved template |
| Telegram | Any time after the lead starts the bot, unless they block it | No time limit |
| Instagram | 24 hours after the lead's last message | Wait for the lead, or use Meta's Human Agent feature (up to 7 days, needs Meta's approval, not built) |

## What each channel needs

| Channel | Account | Secrets | Incoming messages |
|---|---|---|---|
| WhatsApp | Meta app with WhatsApp. The test number reaches up to 5 verified numbers | `WA_PHONE_NUMBER_ID`, `WA_TOKEN`, `WA_TEMPLATE_NAME`, `WA_TEMPLATE_LANG` | Subscribe to `messages` in the Meta app |
| Telegram | A second bot from @BotFather | `TELEGRAM_LEADS_BOT_TOKEN`, `TELEGRAM_LEADS_WEBHOOK_SECRET` | Set the bot's webhook with `setWebhook` |
| Instagram | Instagram professional account | `IG_ACCOUNT_ID`, `IG_TOKEN` and, only if needed, `IG_APP_SECRET`. The token needs `instagram_business_basic` and `instagram_business_manage_messages` | Subscribe to `messages` for Instagram in the Meta app |

## Example replies

Edit the parts in brackets. On WhatsApp these work only after the lead has answered, because the first message must be an approved template.

**First reply**
> Hi [name], thanks for your interest in a flat in [location]. Is your budget still around [budget]? I can share options that fit.

**Offer a site visit**
> We have [2BHK] flats in [location] within your budget. Would [Saturday 11 am] work for a visit?

**Confirm the visit**
> Your visit is confirmed for [day, time] at [address]. Please ask for [salesperson]. Reply here if you need to change it.

**Lead is not interested**
> Thanks for letting me know, [name]. I'll close your enquiry. Message us here any time if your plans change.

## Common failures

| Problem | Channel | Fix |
|---|---|---|
| Token is wrong or expired | All | Create a new token and update the secret |
| Reply window is closed | WhatsApp | Send the template |
| Reply window is closed | Instagram | Wait for the lead to message |
| Number is not on the test list | WhatsApp | Add and verify it in API Setup |
| Lead never started the bot, or blocked it | Telegram | Call the lead or use WhatsApp |
| No answer from the channel | All | Check with the lead before retrying, or they may get it twice |

## Where it is in the code

1. Database: `003_channels.sql` adds the `chats` table (Telegram chat ID or Instagram user ID, and the linked lead) and `messages.channel`.
2. Sending: `_shared/channels.ts` has `canSend` and `send` for each channel.
3. Receiving: `telegram-webhook` for Telegram, `meta-webhook` for WhatsApp and Instagram.
4. CRM page: channel buttons that only show channels the lead can be reached on, and a list of chats that still need linking.

## Demo check

- [ ] A chat is started the way its channel requires
- [ ] The lead's message appears in the CRM under the right lead
- [ ] A reply from the CRM reaches the lead
- [ ] A failed message shows its reason and can be retried
