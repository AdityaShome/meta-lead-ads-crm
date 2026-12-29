import { sql } from "./db.ts";

export interface IncomingMessage {
  channel: "telegram" | "instagram";
  externalId: string;
  name: string | null;
  messageId: string; // must be unique inside the channel
  body: string;
  sentAt: Date;
}

/** Saves a message and its chat together. A repeated delivery changes nothing and returns isNew = false. */
export async function saveIncoming(m: IncomingMessage) {
  return await sql.begin(async (tx) => {
    const [chat] = await tx`
      insert into chats (channel, external_id, display_name, last_message_at)
      values (${m.channel}, ${m.externalId}, ${m.name}, ${m.sentAt})
      on conflict (channel, external_id) do update
        set display_name = coalesce(excluded.display_name, chats.display_name),
            last_message_at = greatest(chats.last_message_at, excluded.last_message_at)
      returning id, phone, display_name`;
    const added = await tx`
      insert into messages (id, channel, chat_id, direction, body, channel_message_id, status, created_at)
      values (gen_random_uuid(), ${m.channel}, ${chat.id}, 'in', ${m.body}, ${m.messageId}, 'received', ${m.sentAt})
      on conflict (channel, channel_message_id) do nothing returning id`;
    return { chatId: chat.id, phone: chat.phone, name: chat.display_name, isNew: added.length > 0 };
  });
}

/** Stores a proven phone number and links the newest lead with it. A link made by staff is kept. */
export async function linkByPhone(chatId: number, phone: string): Promise<void> {
  await sql.begin(async (tx) => {
    // Same lock as fetchLead, so a lead and a chat that arrive together still find each other.
    await tx`select pg_advisory_xact_lock(hashtext(${phone}))`;
    await tx`update chats set phone = ${phone}, lead_id = coalesce(lead_id,
               (select id from leads where phone = ${phone} order by submitted_at desc limit 1))
             where id = ${chatId}`;
  });
}
