/** Returns +<country><number>, or null if it can't be a real number. Bare 10-digit numbers are Indian. */
export function normalisePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const hasPlus = raw.trim().startsWith("+");
  let d = raw.replace(/\D/g, "");
  let international = hasPlus;
  if (!hasPlus && d.startsWith("00")) {
    d = d.slice(2);
    international = true;
  }
  if (international && !d.startsWith("91")) return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
  if (d.startsWith("91") && d.length > 10) d = d.slice(2);
  d = d.replace(/^0+/, "");
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}

export interface MetaLead {
  id: string;
  created_time: string;
  form_id?: string;
  field_data?: { name: string; values: string[] }[];
}

export function parseLead(lead: MetaLead) {
  const answers: Record<string, string> = {};
  for (const f of lead.field_data ?? []) answers[f.name] = (f.values ?? []).join(", ");

  const find = (pattern: RegExp) => {
    const key = Object.keys(answers).find((k) => pattern.test(k));
    return key ? answers[key].trim() || null : null;
  };
  const phoneRaw = find(/phone|mobile|whatsapp/i);
  const firstLast = [find(/^first_name$/i), find(/^last_name$/i)].filter(Boolean).join(" ");
  const submittedAt = new Date(lead.created_time);
  if (isNaN(submittedAt.getTime())) throw new Error(`Bad created_time: ${lead.created_time}`);

  return {
    answers,
    fullName: find(/^full_?name$/i) ?? (firstLast || find(/^name$|full.?name|your_name/i)),
    phoneRaw,
    phone: normalisePhone(phoneRaw),
    email: find(/e-?mail/i),
    budget: find(/budget/i),
    location: find(/location|area|locality/i),
    submittedAt,
  };
}

export function istText(date: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  }).format(date) + " IST";
}
