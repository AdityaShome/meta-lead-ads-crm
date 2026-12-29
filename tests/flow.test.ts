// Leads: capture, clean data, retries, missed-lead check, access.
import { sql } from "../supabase/functions/_shared/db.ts";
import { normalisePhone } from "../supabase/functions/_shared/clean.ts";
import { processJobs, RETRY_DELAYS } from "../supabase/functions/_shared/jobs.ts";
import { handler as webhook } from "../supabase/functions/meta-webhook/handler.ts";
import { handler as reconcile } from "../supabase/functions/reconcile/handler.ts";
import { handler as cronJobs } from "../supabase/functions/process-jobs/handler.ts";
import { addLead, count, cron, down, eq, makeDue, OUTSIDER, post, signal, STAFF, telegram, test } from "./helpers.ts";

test("phone formats all become +91", () => {
  for (const p of ["9876543210", "09876543210", "+91 98765-43210", "919876543210", "0091 9876543210", "+91 09876543210"]) eq(normalisePhone(p), "+919876543210", p);
  eq(normalisePhone("9198765432"), "+919198765432", "10 digits that start with 91");
  eq(normalisePhone("+971501234567"), "+971501234567", "foreign");
  for (const p of ["<test lead: dummy data for phone_number>", "12345", "1234567890", "", null]) eq(normalisePhone(p), null, String(p));
  return Promise.resolve();
});
test("a signal becomes one clean lead and one alert", async () => {
  addLead("L1");
  eq(await post(signal("L1")), 200);
  const [l] = await sql`select *, to_char(submitted_at_ist, 'YYYY-MM-DD HH24:MI') ist from leads`;
  eq([l.full_name, l.phone, l.budget, l.preferred_location, l.form_name, l.stage, l.ist],
    ["Asha Rao", "+919876543210", "80L-1Cr", "Sector 62", "Noida Flats", "New", "2026-12-28 01:30"]);
  eq(telegram.length, 1);
});
test("the same signal sent 10 times at once gives one lead and one alert", async () => {
  addLead("L1");
  await Promise.all(Array.from({ length: 10 }, () => post(signal("L1"))));
  await post(signal("L1"));
  eq([await count("leads"), telegram.length], [1, 1]);
});
test("two enquiries from one phone are both kept, second is flagged", async () => {
  addLead("L1"); addLead("L2", "+919876543210");
  await Promise.all([post(signal("L1")), post(signal("L2"))]);
  eq((await sql`select is_repeat_contact r from leads order by id`).map((x) => x.r), [false, true]);
});
test("a dummy phone from the testing tool still saves the lead", async () => {
  addLead("L1", "<test lead: dummy data for phone_number>");
  await post(signal("L1"));
  const [l] = await sql`select phone, phone_raw from leads`;
  eq([l.phone, l.phone_raw], [null, "<test lead: dummy data for phone_number>"]);
});
test("Meta down: logged, retried, then saved", async () => {
  addLead("L1"); down.meta = true;
  eq(await post(signal("L1")), 200);
  eq([await count("leads"), await count("job_failures")], [0, 1]);
  down.meta = false;
  await processJobs(); eq(await count("leads"), 0, "not due yet");
  await makeDue(); await cronJobs(cron());
  eq([await count("leads"), telegram.length], [1, 1]);
});
test("Telegram down: lead is saved anyway, alert goes later", async () => {
  addLead("L1"); down.telegram = true;
  await post(signal("L1"));
  eq([await count("leads"), telegram.length], [1, 0]);
  down.telegram = false; await makeDue(); await processJobs();
  eq([await count("leads"), telegram.length], [1, 1]);
});
test("after all retries the job is dead, staff are told, and reconcile revives it", async () => {
  addLead("L1"); down.meta = true;
  await post(signal("L1"));
  for (let i = 0; i < RETRY_DELAYS.length; i++) { await makeDue(); await processJobs(); }
  eq((await sql`select status from jobs`)[0].status, "dead");
  eq([telegram.length, await count("job_failures")], [1, RETRY_DELAYS.length + 1]);
  down.meta = false; await reconcile(cron());
  eq(await count("leads"), 1);
});
test("reconcile adds missed leads across pages, and only once", async () => {
  addLead("L1"); addLead("L2"); addLead("L3");
  await post(signal("L1"));
  eq(await (await reconcile(cron())).json(), { forms: 1, seen: 3, missing: 2, error: null });
  eq(await count("leads"), 3);
  eq((await (await reconcile(cron())).json()).missing, 0);
  eq(telegram.length, 3);
});
test("reconcile failure is recorded", async () => {
  down.meta = true;
  eq((await reconcile(cron())).status, 500);
  eq(!!(await sql`select error from reconcile_runs`)[0].error, true);
});
test("one bad form does not stop the check of the others", async () => {
  addLead("L1");
  Deno.env.set("META_FORM_IDS", "BAD,F1");
  const result = await (await reconcile(cron())).json();
  Deno.env.delete("META_FORM_IDS");
  eq([result.forms, result.missing, result.error.startsWith("Form BAD:")], [1, 1, true]);
  eq(await count("leads"), 1);
});
test("a failing check alerts staff once, again after it recovers, and retries an alert that was not sent", async () => {
  down.meta = true; down.telegram = true; await reconcile(cron());
  eq(telegram.length, 0);
  down.telegram = false; await reconcile(cron()); await reconcile(cron());
  eq(telegram.length, 1, "sent on the second run, not repeated on the third");
  down.meta = false; await reconcile(cron());
  down.meta = true; await reconcile(cron());
  eq(telegram.length, 2, "failing again after a good run");
});
test("a missing form name does not block the lead and is filled in later", async () => {
  addLead("L1"); down.formName = true;
  await post(signal("L1"));
  eq((await sql`select form_name f from leads`)[0].f, "Form F1");
  down.formName = false; Deno.env.set("META_FORM_IDS", " F1 ");
  await reconcile(cron());
  Deno.env.delete("META_FORM_IDS");
  eq((await sql`select form_name f from leads`)[0].f, "Noida Flats");
});
test("a job left by a crashed worker is picked up", async () => {
  addLead("L1");
  await sql`insert into jobs (kind, key, status, locked_at) values ('fetch_lead', 'L1', 'processing', now() - interval '6 minutes')`;
  await processJobs(); eq(await count("leads"), 1);
});
test("strangers are refused", async () => {
  eq(await post(signal("L1"), "wrong"), 401);
  eq((await cronJobs(cron("nope"))).status, 403);
  eq((await reconcile(cron("nope"))).status, 403);
  eq((await webhook(new Request("http://x/?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=1"), () => {})).status, 403);
  const ok = await webhook(new Request("http://x/?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=77"), () => {});
  eq(await ok.text(), "77");
  eq(await count("jobs"), 0);
});
test("browser access: staff read and change stage, others get nothing", async () => {
  addLead("L1"); await post(signal("L1"));
  const as = (role: string, user: string, q: string) => sql.begin(async (tx) => {
    await tx.unsafe(`set local role ${role}; set local test.uid = '${user}'`);
    const rows = await tx.unsafe(q); return rows.count;
  }).catch(() => "denied");
  eq(await as("authenticated", STAFF, "select * from leads"), 1);
  eq(await as("authenticated", STAFF, "update leads set stage = 'Contacted'"), 1);
  eq(await as("authenticated", STAFF, "update leads set phone = null"), "denied");
  eq(await as("authenticated", STAFF, "delete from leads"), "denied");
  eq(await as("authenticated", OUTSIDER, "select * from leads"), 0);
  eq(await as("authenticated", OUTSIDER, "select retry_job(1)"), "denied");
  eq(await as("anon", OUTSIDER, "select * from leads"), "denied");
});
