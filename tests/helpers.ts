// Shared by the test files. They run the real handlers against a real Postgres. Only Meta, Telegram and Supabase Auth are faked.
import { sql } from "../supabase/functions/_shared/db.ts";
import { handler as webhook } from "../supabase/functions/meta-webhook/handler.ts";
import { handler as sendMessage } from "../supabase/functions/send-message/handler.ts";
import { handler as telegramWebhook } from "../supabase/functions/telegram-webhook/handler.ts";

export const STAFF = "11111111-1111-4111-8111-111111111111";
export const OUTSIDER = "22222222-2222-4222-8222-222222222222";
// deno-lint-ignore no-explicit-any
export type Any = any;
export const metaLeads = new Map<string, Any>();
export const telegram: string[] = [];
export const waSent: Any[] = [];
export const botSent: Any[] = [];
export const igSent: Any[] = [];
export const down = { meta: false, telegram: false, formName: false, igName: false, wa: "", ig: "", leadsBot: "" };

globalThis.fetch = ((input: URL | string, init: Any = {}) => {
  const url = new URL(String(input));
  const res = (b: unknown, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s }));
  if (url.host === "api.telegram.org") {
    if (down.telegram) return res({ description: "Bad Gateway" }, 502);
    const body = JSON.parse(init.body);
    if (url.pathname.startsWith("/botleads/")) {
      if (down.leadsBot === "timeout") return Promise.reject(new TypeError("network"));
      if (down.leadsBot) return res({ ok: false, description: down.leadsBot }, 403);
      botSent.push(body);
      return res({ ok: true, result: { message_id: 1000 + botSent.length } });
    }
    telegram.push(body.text);
    return res({ ok: true });
  }
  if (url.pathname === "/auth/v1/user") {
    const id = init.headers.authorization === "Bearer staff" ? STAFF : init.headers.authorization === "Bearer outsider" ? OUTSIDER : null;
    return id ? res({ id }) : res({}, 401);
  }
  const path = url.pathname.split("/").slice(2).join("/");
  if (url.host === "graph.instagram.com") {
    if (path !== "IGACCOUNT/messages") return down.igName ? res({ error: { message: "No" } }, 400) : res({ name: "Asha", username: "asha.r" });
    if (down.ig) return res({ error: { code: 10, message: down.ig } }, 400);
    igSent.push(JSON.parse(init.body));
    return res({ message_id: "mid.out" + igSent.length });
  }
  if (path === "WAPHONE/messages") {
    if (down.wa === "timeout") return Promise.reject(new TypeError("network"));
    if (down.wa) return res({ error: { code: 131030, message: down.wa } }, 400);
    waSent.push(JSON.parse(init.body));
    return res({ messages: [{ id: "wamid." + waSent.length }] });
  }
  if (down.meta) return res({ error: { code: 190, message: "Invalid token" } }, 401);
  if (path === "PAGE/leadgen_forms") return res({ data: [{ id: "F1", name: "Noida Flats" }] });
  if (path === "F1/leads") { // two pages, to test paging
    const all = [...metaLeads.keys()].map((id) => ({ id }));
    return url.searchParams.get("after")
      ? res({ data: all.slice(1), paging: { cursors: { after: "x" } } })
      : res({ data: all.slice(0, 1), paging: { cursors: { after: "x" }, next: "https://more" } });
  }
  if (path === "F1") return down.formName ? res({ error: { code: 200, message: "No permission" } }, 403) : res({ name: "Noida Flats" });
  return metaLeads.has(path) ? res(metaLeads.get(path)) : res({ error: { code: 100, message: "Unknown lead" } }, 400);
}) as typeof fetch;

export function eq(a: unknown, b: unknown, what = "") {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);
}
export function addLead(id: string, phone = "098765 43210") {
  metaLeads.set(id, { id, form_id: "F1", created_time: "2026-12-27T20:00:00+0000", field_data: [
    { name: "full_name", values: ["Asha Rao"] }, { name: "phone_number", values: [phone] },
    { name: "what_is_your_budget?", values: ["80L-1Cr"] }, { name: "preferred_location", values: ["Sector 62"] }] });
}
export async function post(body: unknown, secret = "appsecret") {
  const raw = new TextEncoder().encode(JSON.stringify(body));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, raw))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const later: Promise<unknown>[] = [];
  const r = await webhook(new Request("http://x/", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + sig } }), (p) => later.push(p));
  await Promise.all(later);
  return r.status;
}
export const signal = (id: string) => ({ object: "page", entry: [{ changes: [{ field: "leadgen", value: { leadgen_id: id, form_id: "F1", page_id: "PAGE" } }] }] });
export const wa = (value: Any, number = "WAPHONE") => ({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: number }, ...value } }] }] });
export const cron = (secret = "cron") => new Request("http://x/", { method: "POST", body: "{}", headers: { "x-cron-secret": secret } });
export const send = async (body: Any, who = "staff") => (await sendMessage(new Request("http://x/", { method: "POST", body: JSON.stringify(body), headers: { authorization: "Bearer " + who, apikey: "pk" } }))).status;
export const count = async (t: string) => Number((await sql.unsafe(`select count(*) n from ${t}`))[0].n);
export const makeDue = () => sql`update jobs set next_run_at = now() where status = 'pending'`;
async function reset() {
  await sql`truncate chats, leads, jobs, job_failures, messages, reconcile_runs, staff restart identity cascade`;
  await sql`insert into staff values (${STAFF}, 'Aditya')`;
  metaLeads.clear(); telegram.length = 0; waSent.length = botSent.length = igSent.length = 0;
  Object.assign(down, { meta: false, telegram: false, formName: false, igName: false, wa: "", ig: "", leadsBot: "" });
}
export const test = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await reset(); await fn(); } });
export async function telegramUpdate(message: Any, secret = "tgsecret") {
  return (await telegramWebhook(new Request("http://x/", { method: "POST", body: JSON.stringify({ update_id: 1, message }), headers: { "x-telegram-bot-api-secret-token": secret } }))).status;
}
