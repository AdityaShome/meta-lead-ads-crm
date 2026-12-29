import { sql } from "../_shared/db.ts";
import { env, errorText, isCron, json } from "../_shared/env.ts";
import { graph, graphAll } from "../_shared/meta.ts";
import { processJobs } from "../_shared/jobs.ts";
import { sendTelegram } from "../_shared/telegram.ts";

interface Form {
  id: string;
  name?: string;
}

const DEFAULT_HOURS = 48; // longer than the 36 hours Meta keeps retrying a signal

/** Compares the leads stored in Meta with the CRM and queues any that are missing. */
export async function handler(req: Request): Promise<Response> {
  if (!isCron(req)) return json({ error: "Forbidden" }, 403);
  const { hours = DEFAULT_HOURS } = await req.json().catch(() => ({}));
  const [run] = await sql`insert into reconcile_runs default values returning id`;
  const count = { forms: 0, seen: 0, missing: 0 };
  const errors: string[] = [];
  try {
    const token = env("META_PAGE_TOKEN");
    const since = Math.floor(Date.now() / 1000) - Number(hours) * 3600;
    for (const form of await listForms(token)) {
      try { // one bad form must not stop the others
        const found = await checkForm(form, token, since);
        count.forms++;
        count.seen += found.seen;
        count.missing += found.missing;
      } catch (e) {
        errors.push(`Form ${form.name ?? form.id}: ${errorText(e)}`);
      }
    }
  } catch (e) {
    errors.push(errorText(e));
  }
  const error = await alertStaff(run.id, errors.join("; ").slice(0, 500) || null);
  await sql`update reconcile_runs set finished_at = now(), forms_checked = ${count.forms},
            leads_seen = ${count.seen}, missing_found = ${count.missing}, error = ${error} where id = ${run.id}`;
  await processJobs();
  return json({ ...count, error }, error ? 500 : 200);
}

/** Tells staff when the check starts failing or fails in a new way, not every 15 minutes. Returns the error to save. */
async function alertStaff(runId: number, error: string | null): Promise<string | null> {
  if (!error) return null;
  const [last] = await sql`select error from reconcile_runs
                           where id < ${runId} and finished_at is not null order by id desc limit 1`;
  if (last?.error === error) return error;
  try {
    await sendTelegram(`Needs attention: the missed-lead check failed\n${error}`);
    return error;
  } catch (e) {
    // Saved with the error, so the next run sees a difference and tries the alert again.
    return `${error} (alert not sent: ${errorText(e)})`;
  }
}

async function checkForm(form: Form, token: string, since: number): Promise<{ seen: number; missing: number }> {
  if (form.name) {
    await sql`update leads set form_name = ${form.name}
              where form_id = ${form.id} and form_name = ${"Form " + form.id}`;
  }
  const leads = await graphAll(`${form.id}/leads`, token, {
    fields: "id",
    limit: "100",
    filtering: JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: since }]),
  });
  return { seen: leads.length, missing: await queueMissing(leads.map((l) => String(l.id))) };
}

/** The forms in META_FORM_IDS, or every form on the Page when that is empty. */
async function listForms(token: string): Promise<Form[]> {
  const ids = Deno.env.get("META_FORM_IDS");
  if (ids) {
    return await Promise.all(ids.split(",").map(async (raw) => {
      const id = raw.trim();
      const form = await graph(id, token, { params: { fields: "name" } }).catch(() => ({})); // the name is optional
      return { id, name: form.name };
    }));
  }
  return await graphAll(`${env("META_PAGE_ID")}/leadgen_forms`, token, { fields: "id,name", limit: "100" });
}

/** Skips leads already saved or already being worked on. Revives dead jobs. */
async function queueMissing(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const queued = await sql`
    insert into jobs (kind, key, payload)
    select 'fetch_lead', m.leadgen_id, '{"source":"reconcile"}'::jsonb
    from unnest(${ids}::text[]) as m(leadgen_id)
    where not exists (select 1 from leads l where l.leadgen_id = m.leadgen_id)
    on conflict (kind, key) do update
      set status = 'pending', attempts = 0, next_run_at = now(), payload = excluded.payload
      where jobs.status in ('done','dead')
    returning id`;
  return queued.length;
}
