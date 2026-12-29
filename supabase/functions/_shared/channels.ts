import { env } from "./env.ts";
import { graph } from "./meta.ts";
import { telegram } from "./telegram.ts";

export type ChannelName = "whatsapp" | "telegram" | "instagram";
export interface OutgoingMessage {
  id: string;
  to: string; // phone number, Telegram chat ID or Instagram-scoped user ID
  kind: "text" | "template";
  text: string;
}
interface Channel {
  /** Why this message can't be sent now, or null if it can. windowOpen = the lead wrote in the last 24 hours. */
  canSend(m: OutgoingMessage, windowOpen: boolean): string | null;
  /** Sends it and returns the channel's own message ID. */
  send(m: OutgoingMessage): Promise<string | null>;
}

const whatsapp: Channel = {
  canSend(m, windowOpen) {
    if (m.text.length > 4096) return "WhatsApp allows up to 4096 characters.";
    if (m.kind === "text" && !windowOpen) {
      return "WhatsApp allows free text only within 24 hours of the lead's last message. Send the template first.";
    }
    return null;
  },
  async send(m) {
    const content = m.kind === "template"
      ? { template: { name: env("WA_TEMPLATE_NAME"), language: { code: env("WA_TEMPLATE_LANG") } } }
      : { text: { body: m.text } };
    const data = await graph(`${env("WA_PHONE_NUMBER_ID")}/messages`, env("WA_TOKEN"), {
      body: {
        messaging_product: "whatsapp", recipient_type: "individual", to: m.to, type: m.kind,
        biz_opaque_callback_data: m.id, ...content,
      },
    });
    return data.messages?.[0]?.id ?? null;
  },
};

const telegramChannel: Channel = {
  canSend(m) {
    if (m.kind === "template") return "Telegram has no templates.";
    return m.text.length > 4096 ? "Telegram allows up to 4096 characters." : null;
  },
  async send(m) {
    const sent = await telegram(env("TELEGRAM_LEADS_BOT_TOKEN"), "sendMessage", { chat_id: m.to, text: m.text });
    return telegramMessageId(m.to, sent.message_id);
  },
};

const instagram: Channel = {
  canSend(m, windowOpen) {
    if (m.kind === "template") return "Instagram has no templates.";
    if (new TextEncoder().encode(m.text).length > 1000) {
      return "Instagram allows up to 1000 bytes: about 1000 English letters, or about 330 Hindi ones.";
    }
    return windowOpen ? null : "Instagram allows replies only within 24 hours of the lead's last message. Wait for the lead to write.";
  },
  async send(m) {
    const data = await graph(`${env("IG_ACCOUNT_ID")}/messages`, env("IG_TOKEN"), {
      host: "graph.instagram.com",
      body: { recipient: { id: m.to }, message: { text: m.text } },
    });
    return data.message_id ?? null;
  },
};

export const CHANNELS: Record<ChannelName, Channel> = { whatsapp, telegram: telegramChannel, instagram };

/** Telegram numbers messages per chat, so the chat ID is needed to make the ID unique. */
export function telegramMessageId(chatId: string | number, messageId: number): string {
  return `${chatId}:${messageId}`;
}
