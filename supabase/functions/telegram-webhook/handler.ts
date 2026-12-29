import { env, errorText, safeEqual } from "../_shared/env.ts";
import { normalisePhone } from "../_shared/clean.ts";
import { linkByPhone, saveIncoming } from "../_shared/chats.ts";
import { telegramMessageId } from "../_shared/channels.ts";
import { telegram } from "../_shared/telegram.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const SHARE_PHONE = {
  keyboard: [[{ text: "Share my phone number", request_contact: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};

/** Receives messages that leads send to the leads bot. */
export async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  try {
    const secret = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (!safeEqual(secret, env("TELEGRAM_LEADS_WEBHOOK_SECRET"))) return new Response("Forbidden", { status: 403 });
    const { message } = await req.json();
    if (message?.chat?.type === "private" && !message.from?.is_bot) await saveMessage(message);
    return new Response("OK"); // only after everything is saved
  } catch (error) {
    console.error("Telegram webhook:", errorText(error));
    return new Response("Not saved, please resend", { status: 500 }); // Telegram sends it again
  }
}

async function saveMessage(m: Any): Promise<void> {
  const phone = ownPhone(m);
  const chat = await saveIncoming({
    channel: "telegram",
    externalId: String(m.chat.id),
    name: [m.from.first_name, m.from.last_name].filter(Boolean).join(" ") || null,
    messageId: telegramMessageId(m.chat.id, m.message_id),
    body: describe(m, phone),
    sentAt: new Date(m.date * 1000),
  });
  if (phone) await linkByPhone(chat.chatId, phone);
  if (!chat.isNew) return; // a repeat: the lead already got the bot's answer

  if (phone) {
    await answer(m, "Thank you. Our team will reply to you here.", { remove_keyboard: true });
  } else if (m.contact) {
    await answer(m, "Please tap the button below to share your own number.", SHARE_PHONE);
  } else if (isStart(m)) {
    await (chat.phone
      ? answer(m, "Welcome back. Write your message and our team will reply here.")
      : answer(m, "Welcome! Tap the button below to share your phone number, so we can find your enquiry.", SHARE_PHONE));
  }
}

/** Anyone can forward someone else's contact, so it only counts when it belongs to the sender. */
function ownPhone(m: Any): string | null {
  if (!m.contact?.phone_number || m.contact.user_id !== m.from.id) return null;
  const digits = String(m.contact.phone_number).replace(/\D/g, "");
  return normalisePhone(`+${digits}`) ?? `+${digits}`;
}

const isStart = (m: Any) => /^\/start\b/.test(m.text ?? "");

function describe(m: Any, phone: string | null): string {
  if (phone) return `[Shared their phone number: ${phone}]`;
  if (m.contact) return "[Shared a contact that is not their own number]";
  if (isStart(m)) return "[Started the bot]";
  if (m.text) return m.text;
  const type = ["photo", "video", "voice", "audio", "document", "sticker", "location"].find((t) => m[t]) ?? "message";
  return `[${type}: can't be shown here]${m.caption ? ` ${m.caption}` : ""}`;
}

/** The lead's message is already saved, so a failed automatic answer is only logged. */
async function answer(m: Any, text: string, replyMarkup?: unknown): Promise<void> {
  try {
    await telegram(env("TELEGRAM_LEADS_BOT_TOKEN"), "sendMessage", { chat_id: m.chat.id, text, reply_markup: replyMarkup });
  } catch (error) {
    console.error("Telegram automatic answer:", errorText(error));
  }
}
