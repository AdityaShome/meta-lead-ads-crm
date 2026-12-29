import { env, Rejected } from "./env.ts";

/** Calls a Telegram bot. The alerts bot and the leads bot are separate, so the token is passed in. */
export async function telegram(token: string, method: string, body: unknown) {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error("Telegram could not be reached"); // the raw error can contain the bot token
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Rejected(`Telegram ${res.status}: ${data.description ?? "no details"}`);
  return data.result ?? {};
}

/** Alerts the salesperson. */
export async function sendTelegram(text: string): Promise<void> {
  await telegram(env("TELEGRAM_BOT_TOKEN"), "sendMessage", { chat_id: env("TELEGRAM_CHAT_ID"), text });
}
