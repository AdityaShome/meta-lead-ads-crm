import { isCron, json } from "../_shared/env.ts";
import { processJobs } from "../_shared/jobs.ts";

/** Called every minute by cron to run retries. */
export async function handler(req: Request): Promise<Response> {
  if (!isCron(req)) return json({ error: "Forbidden" }, 403);
  return json(await processJobs());
}
