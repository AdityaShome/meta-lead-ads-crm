import postgres from "npm:postgres@3.4.5";
import { env } from "./env.ts";

export const sql = postgres(env("SUPABASE_DB_URL"), { max: 3, prepare: false, idle_timeout: 20 });
