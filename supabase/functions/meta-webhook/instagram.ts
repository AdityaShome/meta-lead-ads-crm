import { sql } from "../_shared/db.ts";
import { env, errorText } from "../_shared/env.ts";
import { graph } from "../_shared/meta.ts";
import { saveIncoming } from "../_shared/chats.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** Saves Instagram messages. Returns the senders whose name is not known yet. */
export async function saveInstagram(entries: Any[]): Promise<string[]> {
  const unnamed = new Set<string>();
  for (const entry of entries) {
    if (String(entry.id) !== env("IG_ACCOUNT_ID")) {
      console.warn(`Instagram: ignored a message for account ${entry.id}, which is not IG_ACCOUNT_ID`);
      continue;
    }
    for (const { sender, message, timestamp } of entry.messaging ?? []) {
      if (!message?.mid || message.is_echo) continue; // an echo is a message we sent ourselves
      if (message.is_deleted) {
        await sql`update messages set body = '[Deleted by the lead]'
                  where channel = 'instagram' and channel_message_id = ${message.mid}`;
        continue;
      }
      const chat = await saveIncoming({
        channel: "instagram",
        externalId: String(sender.id),
        name: null,
        messageId: message.mid,
        body: message.text ?? `[${message.attachments?.[0]?.type ?? "message"}: open Instagram to view]`,
        sentAt: readTime(timestamp),
      });
      if (!chat.name) unnamed.add(String(sender.id));
    }
  }
  return [...unnamed];
}

/** Staff need a name to know which lead this is. If it fails, the next message tries again. */
export async function fillNames(senderIds: string[]): Promise<void> {
  for (const id of senderIds) {
    try {
      const user = await graph(id, env("IG_TOKEN"), { host: "graph.instagram.com", params: { fields: "name,username" } });
      const name = [user.name, user.username && `@${user.username}`].filter(Boolean).join(" ");
      if (name) await sql`update chats set display_name = ${name} where channel = 'instagram' and external_id = ${id}`;
    } catch (error) {
      console.error("Instagram name:", errorText(error));
    }
  }
}

/** Meta's examples use milliseconds but the docs don't say so. Seconds are accepted too. */
function readTime(value: unknown): Date {
  const n = Number(value);
  if (!n) return new Date();
  return new Date(n > 1e11 ? n : n * 1000);
}
