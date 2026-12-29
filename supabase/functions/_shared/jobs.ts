import { sql } from "./db.ts";
import { env, errorText } from "./env.ts";
import { graph } from "./meta.ts";
import { istText, type MetaLead, parseLead } from "./clean.ts";
import { sendTelegram } from "./telegram.ts";

/** Wait before each retry, in seconds: about 11 hours in total, then the job is marked dead. */
export const RETRY_DELAYS = [30, 60, 120, 300, 900, 3600, 10800, 21600];
const RUN_FOR_MS = 45_000;

interface Job {
  id: number;
  kind: "fetch_lead" | "alert_lead";
  key: string;
  payload: { source?: "webhook" | "reconcile" };
  attempts: number;
}

/** Runs every job that is due. Safe to call many times at once: a job is locked by one worker only. */
export async function processJobs(): Promise<{ done: number; failed: number }> {
  const stopAt = Date.now() + RUN_FOR_MS;
  const result = { done: 0, failed: 0 };
  while (Date.now() < stopAt) {
    const job = await claimJob();
    if (!job) break;
    try {
      if (job.kind === "fetch_lead") await fetchLead(job);
      else await alertLead(job);
      result.done++;
    } catch (error) {
      await recordFailure(job, errorText(error));
      result.failed++;
    }
  }
  return result;
}

/** Takes the oldest due job. A job stuck in "processing" for 5 minutes (a crash) is taken again. */
async function claimJob(): Promise<Job | undefined> {
  const [job] = await sql<Job[]>`
    update jobs set status = 'processing', attempts = attempts + 1, locked_at = now()
    where id = (
      select id from jobs
      where (status = 'pending' and next_run_at <= now())
         or (status = 'processing' and locked_at < now() - interval '5 minutes')
      order by next_run_at limit 1 for update skip locked
    )
    returning id, kind, key, payload, attempts`;
  return job;
}

async function fetchLead(job: Job): Promise<void> {
  const token = env("META_PAGE_TOKEN");
  const raw = await graph(job.key, token, { params: { fields: "id,created_time,form_id,field_data" } }) as MetaLead;
  const lead = parseLead(raw);
  const formId = raw.form_id ?? null;
  const formName = await getFormName(job, formId, token);

  // The lead, its alert job and "done" are saved together, or not at all.
  await sql.begin(async (tx) => {
    // Two leads from one phone wait for each other here, so the repeat flag is always right.
    if (lead.phone) await tx`select pg_advisory_xact_lock(hashtext(${lead.phone}))`;
    await tx`
      insert into leads (leadgen_id, page_id, form_id, form_name, full_name, phone, phone_raw, email,
                         budget, preferred_location, answers, submitted_at, source, is_repeat_contact)
      values (${job.key}, ${env("META_PAGE_ID")}, ${formId}, ${formName}, ${lead.fullName}, ${lead.phone},
              ${lead.phoneRaw}, ${lead.email}, ${lead.budget}, ${lead.location}, ${tx.json(lead.answers)},
              ${lead.submittedAt}, ${job.payload.source ?? "webhook"},
              exists (select 1 from leads where phone = ${lead.phone}))
      on conflict (leadgen_id) do nothing`;
    // A Telegram chat that shared this number before the lead was saved.
    if (lead.phone) {
      await tx`update chats set lead_id = (select id from leads where leadgen_id = ${job.key})
               where phone = ${lead.phone} and lead_id is null`;
    }
    await tx`insert into jobs (kind, key) values ('alert_lead', ${job.key}) on conflict (kind, key) do nothing`;
    await tx`update jobs set status = 'done', finished_at = now(), last_error = null where id = ${job.id}`;
  });
}

/** A missing form name must not hold back a lead: log it, use the ID, and let reconcile fill the name in. */
async function getFormName(job: Job, formId: string | null, token: string): Promise<string> {
  if (!formId) return "Unknown form";
  try {
    const form = await graph(formId, token, { params: { fields: "name" } });
    if (form.name) return form.name;
  } catch (error) {
    await logFailure(job, `Form name: ${errorText(error)}`);
  }
  return `Form ${formId}`;
}

async function alertLead(job: Job): Promise<void> {
  const [lead] = await sql`select * from leads where leadgen_id = ${job.key}`;
  if (!lead) throw new Error("Lead is not in the CRM");
  await sendTelegram([
    lead.is_repeat_contact ? "New lead (has enquired before)" : "New lead",
    `Name: ${lead.full_name ?? "-"}`,
    `Phone: ${lead.phone ?? `${lead.phone_raw ?? "-"} (check number)`}`,
    `Budget: ${lead.budget ?? "-"}`,
    `Location: ${lead.preferred_location ?? "-"}`,
    `Form: ${lead.form_name}`,
    `Submitted: ${istText(lead.submitted_at)}`,
  ].join("\n"));
  await sql`update jobs set status = 'done', finished_at = now(), last_error = null where id = ${job.id}`;
}

async function logFailure(job: Job, error: string): Promise<void> {
  await sql`insert into job_failures (job_id, kind, key, attempt, error)
            values (${job.id}, ${job.kind}, ${job.key}, ${job.attempts}, ${error})`;
}

async function recordFailure(job: Job, error: string): Promise<void> {
  const delay = RETRY_DELAYS[job.attempts - 1];
  await logFailure(job, error);
  if (delay !== undefined) {
    await sql`update jobs set status = 'pending', last_error = ${error},
              next_run_at = now() + make_interval(secs => ${delay}) where id = ${job.id}`;
    return;
  }
  await sql`update jobs set status = 'dead', last_error = ${error}, finished_at = now() where id = ${job.id}`;
  await sendTelegram(`Needs attention: ${job.kind} failed ${job.attempts} times for lead ${job.key}\n${error}`)
    .catch((e) => console.error("Could not send the failure alert:", errorText(e)));
}
