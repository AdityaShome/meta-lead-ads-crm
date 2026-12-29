// Chatting with leads on WhatsApp, Telegram and Instagram.
import { sql } from "../supabase/functions/_shared/db.ts";
import { addLead, type Any, botSent, count, down, eq, igSent, OUTSIDER, post, send, signal, STAFF, telegram, telegramUpdate, test, wa, waSent } from "./helpers.ts";

const now = () => Math.floor(Date.now() / 1000);
let nextId = 1;
const tg = (extra: Any, chat = 555) => ({ message_id: nextId++, date: now(), chat: { id: chat, type: "private" }, from: { id: chat, first_name: "Asha", is_bot: false }, ...extra });
const contact = (phone: string, owner = 555) => ({ contact: { phone_number: phone, first_name: "Asha", user_id: owner } });
const ig = (mid: string, extra: Any = {}, timestamp = Date.now(), account = "IGACCOUNT") => ({ object: "instagram", entry: [{ id: account, time: 1, messaging: [
  { sender: { id: "IGUSER" }, recipient: { id: account }, timestamp, message: { mid, text: "Is the flat available?", ...extra } }] }] });
const chatRow = async () => (await sql`select * from chats`)[0];
const text = (channel: string, chat_id: Any, body = "Hello") => ({ id: crypto.randomUUID(), channel, chat_id, kind: "text", body });
const asUser = (user: string, q: string) => sql.begin(async (tx) => {
  await tx.unsafe(`set local role authenticated; set local test.uid = '${user}'`);
  return (await tx.unsafe(q)).count;
}).catch(() => "denied");

test("WhatsApp: template first, reply opens free text, statuses move forward", async () => {
  addLead("L1"); await post(signal("L1"));
  const id = crypto.randomUUID(), id2 = crypto.randomUUID();
  const text = { id: id2, lead_id: 1, kind: "text", body: "Hello Asha" };
  eq(await send(text), 409, "text before reply");
  eq(await send({ id, lead_id: 1, kind: "template" }), 200);
  const reply = { messages: [{ id: "in1", from: "919876543210", type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "Yes, interested" } }] };
  await post(wa(reply)); await post(wa(reply)); // Meta repeats itself
  eq(await count("messages where direction = 'in'"), 1);
  eq((await sql`select lead_id from messages where direction = 'in'`)[0].lead_id, "1");
  eq([await send(text), await send(text)], [200, 200], "double click");
  eq(waSent.length, 2);
  await post(wa({ statuses: [{ id: "wamid.2", status: "read" }] }));
  await post(wa({ statuses: [{ id: "wamid.2", status: "delivered" }] }));
  eq((await sql`select status from messages where id = ${id2}`)[0].status, "read");
});
test("WhatsApp: failures are shown and can be retried", async () => {
  addLead("L1"); await post(signal("L1"));
  const m = { id: crypto.randomUUID(), lead_id: 1, kind: "template" };
  down.wa = "Recipient not allowed";
  eq(await send(m), 502);
  eq((await sql`select status, error from messages`)[0], { status: "failed", error: "Meta 400 (code 131030): Recipient not allowed" });
  down.wa = "timeout"; eq(await send(m), 502);
  const lost = { id: crypto.randomUUID(), lead_id: 1, kind: "template" }; // we saw a timeout, but it was delivered
  await send(lost);
  await post(wa({ statuses: [{ id: "wamid.lost", status: "delivered", biz_opaque_callback_data: lost.id }] }));
  eq((await sql`select status, error from messages where id = ${lost.id}`)[0], { status: "delivered", error: null });
  await sql`delete from messages where id = ${lost.id}`;
  down.wa = ""; eq(await send(m), 200);
  eq((await sql`select status, error from messages`)[0], { status: "sent", error: null });
  await post(wa({ statuses: [{ id: "wamid.1", status: "failed", errors: [{ code: 131047, title: "Re-engagement" }] }] }));
  eq((await sql`select status from messages`)[0].status, "failed");
});
test("WhatsApp: only staff can send, and only to valid numbers", async () => {
  addLead("L1", "123"); await post(signal("L1"));
  const m = { id: crypto.randomUUID(), lead_id: 1, kind: "template" };
  eq([await send(m, "nobody"), await send(m, "outsider"), await send(m)], [401, 401, 422]);
  await post(wa({ messages: [{ id: "z", from: "919999999999", type: "text", timestamp: "1", text: { body: "x" } }] }, "OTHER"));
  eq(await count("messages"), 0);
});
test("Telegram: start, share number, matched to the lead, staff reply", async () => {
  addLead("L1"); await post(signal("L1"));
  eq(await telegramUpdate(tg({ text: "/start" })), 200);
  eq([(await chatRow()).lead_id, botSent[0].reply_markup.keyboard[0][0].request_contact], [null, true]);
  await telegramUpdate(tg(contact("919876543210")));
  const c = await chatRow();
  eq([c.lead_id, c.phone, c.display_name], ["1", "+919876543210", "Asha"]);
  eq(botSent[1].reply_markup, { remove_keyboard: true });
  const m = text("telegram", c.id);
  eq([await send(m), await send(m)], [200, 200], "double click");
  eq([botSent.length, botSent[2]], [3, { chat_id: "555", text: "Hello" }]);
  eq((await sql`select status, channel_message_id i from messages where id = ${m.id}`)[0], { status: "sent", i: "555:1003" });
  eq(telegram.length, 1, "salesperson alerts are separate");
});
test("Telegram: a repeated update is saved and answered once, and IDs may repeat in other chats", async () => {
  const start = tg({ text: "/start" });
  await Promise.all([telegramUpdate(start), telegramUpdate(start), telegramUpdate(start)]);
  eq([await count("messages"), await count("chats"), botSent.length], [1, 1, 1]);
  await telegramUpdate({ ...start, chat: { id: 777, type: "private" }, from: { id: 777, first_name: "Ravi" } });
  eq([await count("messages"), await count("chats")], [2, 2]);
});
test("Telegram: someone else's contact is not trusted", async () => {
  addLead("L1"); await post(signal("L1"));
  await telegramUpdate(tg(contact("919876543210", 999)));
  await telegramUpdate(tg({ contact: { phone_number: "919876543210", first_name: "Asha" } }));
  const c = await chatRow();
  eq([c.lead_id, c.phone], [null, null]);
});
test("Telegram: a chat that comes before the lead is linked when the lead arrives", async () => {
  await telegramUpdate(tg(contact("+91 98765 43210")));
  eq((await chatRow()).lead_id, null);
  addLead("L1"); await post(signal("L1"));
  eq((await chatRow()).lead_id, "1");
});
test("Telegram: lead and contact at the same moment still find each other", async () => {
  for (let i = 0; i < 10; i++) {
    const phone = `98765432${10 + i}`;
    addLead("R" + i, phone);
    await Promise.all([post(signal("R" + i)), telegramUpdate(tg(contact("91" + phone, 600 + i), 600 + i))]);
  }
  eq([await count("chats"), await count("chats where lead_id is null")], [10, 0]);
});
test("Telegram: strangers, groups and bots are ignored", async () => {
  eq(await telegramUpdate(tg({ text: "hi" }), "wrong"), 403);
  await telegramUpdate({ ...tg({ text: "hi" }), chat: { id: -5, type: "group" } });
  await telegramUpdate({ ...tg({ text: "hi" }), from: { id: 5, is_bot: true } });
  eq(await count("chats"), 0);
});
test("Telegram: bot answer fails, message is kept; blocked and timed-out sends can be retried", async () => {
  down.leadsBot = "Forbidden: bot was blocked by the user";
  eq(await telegramUpdate(tg({ text: "/start" })), 200);
  eq(await count("messages"), 1);
  const m = text("telegram", (await chatRow()).id);
  eq(await send(m), 502);
  eq((await sql`select error from messages where id = ${m.id}`)[0].error, "Telegram 403: Forbidden: bot was blocked by the user");
  down.leadsBot = "timeout"; eq(await send(m), 502);
  eq((await sql`select error from messages where id = ${m.id}`)[0].error, "No answer from telegram. It may have been delivered, so check before retrying.");
  down.leadsBot = ""; eq(await send(m), 200);
  eq((await sql`select status, error from messages where id = ${m.id}`)[0], { status: "sent", error: null });
});
test("Telegram message does not open the WhatsApp window", async () => {
  addLead("L1"); await post(signal("L1"));
  await telegramUpdate(tg(contact("919876543210")));
  eq(await send({ id: crypto.randomUUID(), channel: "whatsapp", lead_id: 1, kind: "text", body: "Hi" }), 409);
  eq(waSent.length, 0);
});
test("Instagram: saved once, named, linked by staff, answered", async () => {
  addLead("L1"); await post(signal("L1"));
  eq([await post(ig("m1")), await post(ig("m1"))], [200, 200]);
  const c = await chatRow();
  eq([await count("messages"), c.lead_id, c.display_name], [1, null, "Asha @asha.r"]);
  eq(await asUser(OUTSIDER, `select link_chat(${c.id}, 1)`), "denied");
  eq(await asUser(OUTSIDER, "select * from chats"), 0);
  eq(await asUser(STAFF, `update chats set lead_id = 1`), "denied");
  eq(await asUser(STAFF, `select link_chat(${c.id}, 1)`), 1);
  eq((await chatRow()).lead_id, "1");
  eq(await send(text("instagram", c.id)), 200);
  eq(igSent, [{ recipient: { id: "IGUSER" }, message: { text: "Hello" } }]);
  await post(ig("mid.out1", { is_echo: true }));
  eq(await count("messages"), 2, "echo of our own message is not saved again");
  await asUser(STAFF, `select link_chat(${c.id}, null)`);
  eq((await chatRow()).lead_id, null, "unlinked");
});
test("Instagram: 24-hour window and length limit", async () => {
  await post(ig("old", {}, Date.now() - 25 * 3600_000));
  const c = await chatRow();
  eq(await send(text("instagram", c.id)), 409, "window closed");
  await post(ig("new"));
  eq(await send(text("instagram", c.id, "न".repeat(334))), 409, "1002 bytes");
  eq(await send(text("instagram", c.id, "न".repeat(333))), 200, "999 bytes");
  eq(await send({ ...text("instagram", c.id), kind: "template" }), 409);
  down.ig = "Token expired"; eq(await send(text("instagram", c.id)), 502);
});
test("Instagram: other accounts ignored, deleted text removed, missing name filled in later", async () => {
  await post(ig("x", {}, Date.now(), "OTHER")); eq(await count("chats"), 0);
  down.igName = true; await post(ig("m1")); eq((await chatRow()).display_name, null);
  down.igName = false; await post(ig("m2")); eq((await chatRow()).display_name, "Asha @asha.r");
  await post(ig("m1", { is_deleted: true, text: undefined }));
  eq((await sql`select body from messages where channel_message_id = 'm1'`)[0].body, "[Deleted by the lead]");
});
test("Instagram: the Instagram app secret is accepted only when it is set", async () => {
  eq(await post(ig("m1"), "igsecret"), 401);
  Deno.env.set("IG_APP_SECRET", "igsecret");
  eq([await post(ig("m1"), "igsecret"), await post(ig("m2"), "wrong")], [200, 401]);
  Deno.env.delete("IG_APP_SECRET");
});
test("a chat can't be used through the wrong channel, or by outsiders", async () => {
  await post(ig("m1"));
  const c = await chatRow();
  eq([await send(text("telegram", c.id)), await send(text("fax", c.id)), await send(text("instagram", c.id), "outsider")], [422, 400, 401]);
});
