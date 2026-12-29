import { sql } from "../_shared/db.ts";
import { env, errorText, json, Rejected } from "../_shared/env.ts";
import { type ChannelName, CHANNELS, type OutgoingMessage } from "../_shared/channels.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface Target {
  to: string;
  phone: string | null; // WhatsApp only
  leadId: number | null;
  chatId: number | null; // Telegram and Instagram only
}

/** Sends one message. Body: { id, channel, kind, body } plus lead_id for WhatsApp or chat_id for the others. */
export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const reply = (body: unknown, status = 200) => json(body, status, CORS);
  try {
    const userId = await getStaffId(req);
    if (!userId) return reply({ error: "Please sign in again" }, 401);

    const { id, channel: name = "whatsapp", lead_id, chat_id, kind, body } = await req.json();
    if (!UUID.test(id) || !Object.hasOwn(CHANNELS, name) || !["text", "template"].includes(kind)) {
      return reply({ error: "Message is not valid" }, 400);
    }
    const channel = CHANNELS[name as ChannelName];
    const text = kind === "template" ? `Template: ${env("WA_TEMPLATE_NAME")}` : String(body ?? "").trim();
    if (!text) return reply({ error: "Message is empty" }, 400);

    const target = name === "whatsapp" ? await findLead(lead_id) : await findChat(name, chat_id);
    if (!target) return reply({ error: "This lead can't be reached on this channel" }, 422);
    const message: OutgoingMessage = { id, to: target.to, kind, text };
    const problem = channel.canSend(message, await isWindowOpen(name, target));
    if (problem) return reply({ error: problem }, 409);

    // The browser makes the ID. A new one is saved, a failed one can be retried, anything else is a double click.
    const [saved] = await sql`
      insert into messages (id, channel, phone, chat_id, lead_id, direction, kind, body, status, sent_by)
      values (${id}, ${name}, ${target.phone}, ${target.chatId}, ${target.leadId}, 'out', ${kind}, ${text}, 'sending', ${userId})
      on conflict (id) do update set status = 'sending', error = null, channel_message_id = null, updated_at = now()
        where messages.status = 'failed' and messages.direction = 'out'
          and messages.channel = excluded.channel and messages.body = excluded.body
          and messages.phone is not distinct from excluded.phone
          and messages.chat_id is not distinct from excluded.chat_id
      returning id`;
    if (!saved) return reply({ ok: true, duplicate: true });

    return await send(name, message, reply);
  } catch (error) {
    console.error("send-message:", errorText(error));
    return reply({ error: "Could not send. Please try again." }, 500);
  }
}

async function send(name: ChannelName, message: OutgoingMessage, reply: (b: unknown, s?: number) => Response) {
  let channelMessageId: string | null;
  try {
    channelMessageId = await CHANNELS[name].send(message);
  } catch (error) {
    const reason = error instanceof Rejected
      ? errorText(error)
      : `No answer from ${name}. It may have been delivered, so check before retrying.`;
    await sql`update messages set status = 'failed', error = ${reason}, updated_at = now()
              where id = ${message.id} and status = 'sending'`;
    return reply({ error: reason }, 502);
  }
  // A WhatsApp delivery status may already have arrived, so never move the status backwards.
  await sql`update messages set channel_message_id = coalesce(channel_message_id, ${channelMessageId}),
            status = case when status = 'sending' then 'sent' else status end, updated_at = now() where id = ${message.id}`;
  return reply({ ok: true });
}

async function findLead(leadId: unknown): Promise<Target | null> {
  const [lead] = await sql`select id, phone from leads where id = ${Number(leadId) || 0}`;
  return lead?.phone ? { to: lead.phone, phone: lead.phone, leadId: lead.id, chatId: null } : null;
}

async function findChat(channel: ChannelName, chatId: unknown): Promise<Target | null> {
  const [chat] = await sql`select id, external_id, lead_id from chats
                           where id = ${Number(chatId) || 0} and channel = ${channel}`;
  return chat ? { to: chat.external_id, phone: null, leadId: chat.lead_id, chatId: chat.id } : null;
}

/** Checked per channel: a Telegram message must not open the WhatsApp window. */
async function isWindowOpen(channel: ChannelName, target: Target): Promise<boolean> {
  const [row] = await sql`select 1 from messages where channel = ${channel} and direction = 'in'
                          and (phone = ${target.phone} or chat_id = ${target.chatId})
                          and created_at > now() - interval '24 hours' limit 1`;
  return !!row;
}

/** Asks Supabase Auth who the caller is, then checks the staff list. */
async function getStaffId(req: Request): Promise<string | null> {
  const authorization = req.headers.get("authorization");
  const apikey = req.headers.get("apikey");
  if (!authorization || !apikey) return null;
  const res = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, {
    headers: { authorization, apikey },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const user = await res.json();
  if (!UUID.test(user?.id ?? "")) return null;
  const [staff] = await sql`select user_id from staff where user_id = ${user.id}`;
  return staff?.user_id ?? null;
}
