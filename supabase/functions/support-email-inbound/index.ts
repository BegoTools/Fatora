import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-support-inbound-secret, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const TICKET_REF_EXTRACT_RE = /(FAT-SUP-[A-Z0-9-]+)/i;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function extractEmailAddress(raw: string): string {
  const match = raw.match(/<([^>]+)>/);
  return (match ? match[1] : raw).trim().toLowerCase();
}

function stripQuotedReply(rawText: string): string {
  const normalized = rawText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const kept: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (
      /^On .+ wrote:\s*$/i.test(trimmed) ||
      /^في .+ كتب:\s*$/i.test(trimmed) ||
      /^-{2,}\s*(Original Message|Forwarded message|الرسالة الأصلية)/i.test(trimmed) ||
      /^From:\s+/i.test(trimmed) ||
      trimmed === "--"
    ) {
      break;
    }
    if (trimmed.startsWith(">")) {
      continue;
    }
    kept.push(line);
  }

  return kept.join("\n").trim().slice(0, 2000);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, reason: "method_not_allowed" }, 405);
  }

  const configuredSecret = Deno.env.get("SUPPORT_INBOUND_SECRET")?.trim() || "";
  if (!configuredSecret) {
    return jsonResponse({ ok: false, reason: "inbound_not_configured" }, 500);
  }

  const authHeader = req.headers.get("Authorization") || "";
  const bearerSecret = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const headerSecret = (req.headers.get("X-Support-Inbound-Secret") || "").trim();
  const providedSecret = bearerSecret || headerSecret;

  if (!constantTimeEqual(providedSecret, configuredSecret)) {
    return jsonResponse({ ok: false, reason: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ ok: false, reason: "server_misconfigured" }, 500);
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ ok: false, reason: "invalid_json" }, 400);
  }

  const rawTicketRef = typeof payload.ticketRef === "string" ? payload.ticketRef : "";
  const rawSubject = typeof payload.subject === "string" ? payload.subject : "";
  const refMatch = rawTicketRef.match(TICKET_REF_EXTRACT_RE) || rawSubject.match(TICKET_REF_EXTRACT_RE);
  if (!refMatch) {
    return jsonResponse({ ok: false, reason: "missing_ticket_ref" }, 400);
  }
  const ticketRef = refMatch[1].toUpperCase();

  const ownerEmail = (Deno.env.get("SUPPORT_OWNER_EMAIL") || "ahmed.mabrouk.dev@gmail.com").trim().toLowerCase();
  const rawFrom = String(payload.fromEmail || payload.from || "");
  const senderEmail = extractEmailAddress(rawFrom);
  if (!senderEmail || senderEmail !== ownerEmail) {
    return jsonResponse({ ok: false, reason: "sender_not_authorized" }, 403);
  }

  const rawBody = String(payload.body || payload.text || "");
  const cleanBody = stripQuotedReply(rawBody);
  if (!cleanBody) {
    return jsonResponse({ ok: false, reason: "empty_body" }, 400);
  }

  const emailMessageId = typeof (payload.messageId || payload.message_id) === "string"
    ? String(payload.messageId || payload.message_id).trim().slice(0, 240)
    : null;
  const threadId = typeof payload.threadId === "string" ? payload.threadId.trim().slice(0, 240) : null;
  const senderName = typeof payload.senderName === "string" && payload.senderName.trim()
    ? payload.senderName.trim().slice(0, 80)
    : "الدعم الفني";

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  if (emailMessageId) {
    const { data: existing } = await adminClient
      .from("support_messages")
      .select("id")
      .eq("email_message_id", emailMessageId)
      .maybeSingle();

    if (existing) {
      return jsonResponse({ ok: true, duplicate: true }, 200);
    }
  }

  const { data: ticket, error: ticketError } = await adminClient
    .from("support_tickets")
    .select("id, ticket_ref, email_thread_id")
    .eq("ticket_ref", ticketRef)
    .maybeSingle();

  if (ticketError || !ticket) {
    return jsonResponse({ ok: false, reason: "ticket_not_found" }, 404);
  }

  const { data: inserted, error: insertError } = await adminClient
    .from("support_messages")
    .insert({
      ticket_id: ticket.id,
      ticket_ref: ticket.ticket_ref,
      sender_type: "support",
      sender_user_id: null,
      sender_name: senderName,
      body: cleanBody,
      email_message_id: emailMessageId,
      delivered_via: "gmail_reply",
    })
    .select("id")
    .single();

  if (insertError) {
    return jsonResponse({ ok: false, reason: "insert_failed" }, 500);
  }

  if (threadId && !ticket.email_thread_id) {
    await adminClient
      .from("support_tickets")
      .update({ email_thread_id: threadId })
      .eq("id", ticket.id);
  }

  return jsonResponse({ ok: true, messageId: inserted?.id ?? null, ticketRef: ticket.ticket_ref }, 200);
});
