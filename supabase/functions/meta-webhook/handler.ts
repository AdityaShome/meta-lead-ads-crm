import { sql } from "../_shared/db.ts";
import { env, errorText } from "../_shared/env.ts";
import { hasValidSignature } from "../_shared/meta.ts";
import { processJobs } from "../_shared/jobs.ts";
import { normalisePhone } from "../_shared/clean.ts";
import { fillNames, saveInstagram } from "./instagram.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** One address for all Meta products: new leads ("page"), WhatsApp ("whatsapp_business_account") and "instagram". */
export async function handler(req: Request, runLater: (p: Promise<unknown>) => void): Promise<Response> {
  if (req.method === "GET") return verifySubscription(new URL(req.url));
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await isFromMeta(raw, req.headers.get("x-hub-signature-256")))) {
    return new Response("Bad signature", { status: 401 });
  }

  try {
    const event = JSON.parse(new TextDecoder().decode(raw));
    const changes: Any[] = (event.entry ?? []).flatMap((e: Any) => e.changes ?? []);
    if (event.object === "page") {
      await saveLeadSignals(changes);
      runLater(processJobs().catch((e) => console.error("Worker:", errorText(e))));
    } else if (event.object === "whatsapp_business_account") {
      await saveWhatsApp(changes);
    } else if (event.object === "instagram") {
      const unnamed = await saveInstagram(event.entry ?? []);
      if (unnamed.length) runLater(fillNames(unnamed));
    }
    return new Response("OK"); // only after everything is saved
  } catch (error) {
    console.error("Webhook:", errorText(error));
    return new Response("Not saved, please resend", { status: 500 }); // Meta sends it again
  }
}

/** Instagram Login apps also have an Instagram app secret. If it is set, a signature made with it is accepted too. */
async function isFromMeta(raw: Uint8Array<ArrayBuffer>, signature: string | null): Promise<boolean> {
  if (await hasValidSignature(raw, signature, env("META_APP_SECRET"))) return true;
  const instagramSecret = Deno.env.get("IG_APP_SECRET");
  return !!instagramSecret && await hasValidSignature(raw, signature, instagramSecret);
}

function verifySubscription(url: URL): Response {
  const q = url.searchParams;
  const ok = q.get("hub.mode") === "subscribe" && q.get("hub.verify_token") === env("META_VERIFY_TOKEN");
  return ok ? new Response(q.get("hub.challenge") ?? "") : new Response("Forbidden", { status: 403 });
}

async function saveLeadSignals(changes: Any[]): Promise<void> {
  for (const { field, value } of changes) {
    if (field !== "leadgen" || !value?.leadgen_id) continue;
    await sql`insert into jobs (kind, key, payload)
              values ('fetch_lead', ${String(value.leadgen_id)}, ${sql.json({ ...value, source: "webhook" })})
              on conflict (kind, key) do nothing`;
  }
}

async function saveWhatsApp(changes: Any[]): Promise<void> {
  for (const { field, value } of changes) {
    if (field !== "messages") continue;
    if (value?.metadata?.phone_number_id !== env("WA_PHONE_NUMBER_ID")) continue;
    for (const m of value.messages ?? []) await saveReply(m);
    for (const s of value.statuses ?? []) await saveStatus(s);
  }
}

async function saveReply(m: Any): Promise<void> {
  const phone = normalisePhone(`+${m.from}`) ?? `+${m.from}`;
  const body = m.text?.body ?? m.button?.text ?? `[${m.type ?? "message"}: open WhatsApp to view]`;
  await sql`
    insert into messages (id, channel, phone, lead_id, direction, body, channel_message_id, status, created_at)
    values (gen_random_uuid(), 'whatsapp', ${phone},
            (select id from leads where phone = ${phone} order by submitted_at desc limit 1),
            'in', ${body}, ${m.id}, 'received', to_timestamp(${Number(m.timestamp)}))
    on conflict (channel, channel_message_id) do nothing`;
}

const STATUS_ORDER = ["sending", "sent", "failed", "delivered", "read"];

/** Statuses can arrive late or out of order, so a status only ever moves forward. */
async function saveStatus(s: Any): Promise<void> {
  if (!["sent", "delivered", "read", "failed"].includes(s.status)) return;
  const e = s.errors?.[0];
  const error = e ? `WhatsApp ${e.code}: ${e.error_data?.details ?? e.title ?? "failed"}` : null;
  // Our own ID comes back in biz_opaque_callback_data, which works even before channel_message_id is saved.
  await sql`
    update messages set status = ${s.status}, error = ${error}, channel_message_id = ${s.id}, updated_at = now()
    where direction = 'out' and channel = 'whatsapp'
      and (channel_message_id = ${s.id}
           or (channel_message_id is null and id::text = ${s.biz_opaque_callback_data ?? ""}))
      and (channel_message_id is null
           or array_position(${STATUS_ORDER}::text[], status) < array_position(${STATUS_ORDER}::text[], ${s.status}::text))`;
}
