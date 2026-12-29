import { handler } from "./handler.ts";

// deno-lint-ignore no-explicit-any
Deno.serve((req) => handler(req, (p) => (globalThis as any).EdgeRuntime.waitUntil(p)));
