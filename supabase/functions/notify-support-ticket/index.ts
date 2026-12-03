import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const TICKET_REF_RE = /^FAT-SUP-[A-Z0-9-]+$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOURLY_EMAIL_LIMIT = 30;
const DAILY_EMAIL_LIMIT = 100;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function escapeHtml(value: unknown): string {
  const str = String(value ?? "");
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeHeaderText(value: string, maxLen = 180): string {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ emailed: false, reason: "method_not_allowed" }, 405);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return jsonResponse({ emailed: false, reason: "missing_authorization" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonResponse({ emailed: false, reason: "server_misconfigured" }, 500);
  }

  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: { Authorization: authHeader },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const {
    data: { user },
    error: authError,
  } = await userClient.auth.getUser();

  if (authError || !user) {
    return jsonResponse({ emailed: false, reason: "unauthorized" }, 401);
  }

  let body: { ticketRef?: unknown; messageId?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ emailed: false, reason: "invalid_json" }, 400);
  }

  const ticketRef = typeof body?.ticketRef === "string" ? body.ticketRef.trim() : "";
  if (!TICKET_REF_RE.test(ticketRef)) {
    return jsonResponse({ emailed: false, reason: "invalid_ticket_ref" }, 400);
  }

  const messageId = typeof body?.messageId === "string" && UUID_RE.test(body.messageId.trim())
    ? body.messageId.trim()
    : null;

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data: ticket, error: ticketError } = await adminClient
    .from("support_tickets")
    .select(
      "id, ticket_ref, reporter_user_id, install_id, category, subject, description, app_version, platform, channel, incident_ref, diagnostics, email_thread_id, created_at",
    )
    .eq("ticket_ref", ticketRef)
    .maybeSingle();

  if (ticketError || !ticket) {
    return jsonResponse({ emailed: false, reason: "ticket_not_found" }, 404);
  }

  if (ticket.reporter_user_id !== user.id) {
    return jsonResponse({ emailed: false, reason: "forbidden" }, 403);
  }

  let chatMessage: { id: string; body: string; created_at: string; sender_type: string } | null = null;
  if (messageId) {
    const { data: msgRow } = await adminClient
      .from("support_messages")
      .select("id, body, created_at, sender_type")
      .eq("id", messageId)
      .eq("ticket_id", ticket.id)
      .maybeSingle();
    if (!msgRow || msgRow.sender_type !== "user") {
      return jsonResponse({ emailed: false, reason: "message_not_found" }, 404);
    }
    chatMessage = msgRow;
  }

  const now = Date.now();
  const oneHourAgoIso = new Date(now - 60 * 60 * 1000).toISOString();
  const oneDayAgoIso = new Date(now - 24 * 60 * 60 * 1000).toISOString();

  const [hourlyCountRes, dailyCountRes] = await Promise.all([
    adminClient
      .from("support_messages")
      .select("id", { count: "exact", head: true })
      .eq("sender_user_id", user.id)
      .eq("sender_type", "user")
      .gte("created_at", oneHourAgoIso),
    adminClient
      .from("support_messages")
      .select("id", { count: "exact", head: true })
      .eq("sender_user_id", user.id)
      .eq("sender_type", "user")
      .gte("created_at", oneDayAgoIso),
  ]);

  if (
    (hourlyCountRes.count ?? 0) > HOURLY_EMAIL_LIMIT ||
    (dailyCountRes.count ?? 0) > DAILY_EMAIL_LIMIT
  ) {
    await adminClient
      .from("support_tickets")
      .update({ email_delivery_status: "rate_limited", email_delivery_error: "Rate limit exceeded" })
      .eq("id", ticket.id);
    return jsonResponse({ emailed: false, reason: "rate_limited" }, 202);
  }

  const ownerEmail = Deno.env.get("SUPPORT_OWNER_EMAIL") || "ahmed.mabrouk.dev@gmail.com";
  const fromEmail = Deno.env.get("SUPPORT_FROM_EMAIL") || "Fatora Support <onboarding@resend.dev>";
  const replyToEmail = Deno.env.get("SUPPORT_REPLY_TO_EMAIL") || user.email || undefined;
  const gmailBridgeUrl = Deno.env.get("GMAIL_BRIDGE_WEBHOOK_URL")?.trim() || "";
  const gmailBridgeSecret = Deno.env.get("GMAIL_BRIDGE_SECRET")?.trim() || "";
  const resendApiKey = Deno.env.get("RESEND_API_KEY")?.trim() || "";

  if (!gmailBridgeUrl && !resendApiKey) {
    await adminClient
      .from("support_tickets")
      .update({
        email_delivery_status: "not_configured",
        email_delivery_error: "No GMAIL_BRIDGE_WEBHOOK_URL or RESEND_API_KEY configured",
      })
      .eq("id", ticket.id);
    return jsonResponse({ emailed: false, reason: "email_not_configured" }, 200);
  }

  const safeSubject = sanitizeHeaderText(`[Fatora Support][${ticket.ticket_ref}] ${ticket.subject}`);
  const senderEmail = user.email || "unknown";
  const diagnosticsJson = JSON.stringify(ticket.diagnostics ?? {}, null, 2);
  const messageBodyText = chatMessage ? chatMessage.body : ticket.description;
  const isFollowUp = Boolean(chatMessage);

  const html = `
    <div dir="rtl" style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:640px;margin:0 auto;padding:20px;background:#f8fafc;color:#0f172a;">
      <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">
        <h2 style="margin:0 0 12px;color:#00355f;">${isFollowUp ? "رسالة متابعة في محادثة الدعم الفني — Fatora" : "طلب دعم فني جديد — Fatora"}</h2>
        <p style="margin:0 0 16px;color:#475569;font-size:14px;">تم الإرسال تلقائيًا من داخل التطبيق. يمكنك الرد مباشرةً على هذا البريد ليظهر ردّك داخل الدردشة للعميل.</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
          <tr><td style="padding:6px 0;color:#64748b;width:140px;">رقم المحادثة:</td><td style="padding:6px 0;font-family:monospace;font-weight:700;">${escapeHtml(ticket.ticket_ref)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">التصنيف:</td><td style="padding:6px 0;">${escapeHtml(ticket.category)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">بريد المستخدم:</td><td style="padding:6px 0;direction:ltr;text-align:right;">${escapeHtml(senderEmail)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">الإصدار والمنصة:</td><td style="padding:6px 0;font-family:monospace;direction:ltr;text-align:right;">v${escapeHtml(ticket.app_version)} | ${escapeHtml(ticket.platform)} | ${escapeHtml(ticket.channel)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">معرّف التثبيت:</td><td style="padding:6px 0;font-family:monospace;direction:ltr;text-align:right;">${escapeHtml(ticket.install_id)}</td></tr>
          ${ticket.incident_ref ? `<tr><td style="padding:6px 0;color:#64748b;">مرجع التحديث:</td><td style="padding:6px 0;font-family:monospace;direction:ltr;text-align:right;">${escapeHtml(ticket.incident_ref)}</td></tr>` : ""}
        </table>
        <div style="border-top:1px solid #e2e8f0;padding-top:14px;margin-bottom:14px;">
          <div style="font-size:13px;color:#64748b;margin-bottom:4px;">الموضوع:</div>
          <div style="font-size:15px;font-weight:700;margin-bottom:12px;">${escapeHtml(ticket.subject)}</div>
          <div style="font-size:13px;color:#64748b;margin-bottom:4px;">${isFollowUp ? "الرسالة الجديدة:" : "التفاصيل:"}</div>
          <div style="white-space:pre-wrap;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;font-size:14px;line-height:1.6;">${escapeHtml(messageBodyText)}</div>
        </div>
        ${!isFollowUp ? `
        <div style="border-top:1px solid #e2e8f0;padding-top:14px;">
          <div style="font-size:12px;color:#64748b;margin-bottom:6px;">البيانات الفنية المرفقة:</div>
          <pre dir="ltr" style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;font-size:12px;overflow-x:auto;margin:0;">${escapeHtml(diagnosticsJson)}</pre>
        </div>` : ""}
      </div>
    </div>
  `.trim();

  const text = [
    isFollowUp ? `Support Chat Reply — Fatora` : `New Support Ticket — Fatora`,
    `Ticket Ref: ${ticket.ticket_ref}`,
    `Category: ${ticket.category}`,
    `Reporter: ${senderEmail}`,
    `App: v${ticket.app_version} | ${ticket.platform} | ${ticket.channel}`,
    `Install ID: ${ticket.install_id}`,
    ticket.incident_ref ? `Incident Ref: ${ticket.incident_ref}` : null,
    ``,
    `Subject: ${ticket.subject}`,
    ``,
    isFollowUp ? `Message:` : `Description:`,
    messageBodyText,
    !isFollowUp ? `\nDiagnostics:\n${diagnosticsJson}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  // Priority 1: Gmail Apps Script Bridge (supports native Gmail threading + zero custom domain required)
  if (gmailBridgeUrl && gmailBridgeSecret) {
    try {
      const bridgeRes = await fetch(gmailBridgeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: gmailBridgeSecret,
          action: "send_support_email",
          to: ownerEmail,
          replyTo: replyToEmail,
          subject: safeSubject,
          html,
          text,
          ticketRef: ticket.ticket_ref,
          existingThreadId: ticket.email_thread_id || null,
        }),
      });

      const bridgeData = await bridgeRes.json().catch(() => null);
      if (bridgeRes.ok && bridgeData?.ok) {
        const updateFields: Record<string, unknown> = {
          email_delivery_status: "sent",
          email_delivery_error: null,
        };
        if (typeof bridgeData.threadId === "string" && bridgeData.threadId) {
          updateFields.email_thread_id = bridgeData.threadId;
        }
        await adminClient.from("support_tickets").update(updateFields).eq("id", ticket.id);
        return jsonResponse({ emailed: true, via: "gmail_bridge", threadId: bridgeData.threadId ?? null }, 200);
      }
    } catch {
      // Fall through to Resend if configured
    }
  }

  // Priority 2: Resend API
  if (resendApiKey) {
    const payload: Record<string, unknown> = {
      from: fromEmail,
      to: [ownerEmail],
      subject: safeSubject,
      html,
      text,
      headers: {
        "X-Fatora-Ticket-Ref": ticket.ticket_ref,
      },
    };
    if (replyToEmail) {
      payload.reply_to = replyToEmail;
    }

    try {
      const resendRes = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendApiKey}`,
        },
        body: JSON.stringify(payload),
      });

      if (!resendRes.ok) {
        await adminClient
          .from("support_tickets")
          .update({
            email_delivery_status: "failed",
            email_delivery_error: `Resend HTTP ${resendRes.status}`,
          })
          .eq("id", ticket.id);
        return jsonResponse({ emailed: false, reason: "provider_error" }, 502);
      }

      const resendData = await resendRes.json();
      await adminClient
        .from("support_tickets")
        .update({
          email_delivery_status: "sent",
          email_delivery_error: null,
        })
        .eq("id", ticket.id);

      return jsonResponse({ emailed: true, via: "resend", id: resendData?.id ?? null }, 200);
    } catch {
      await adminClient
        .from("support_tickets")
        .update({
          email_delivery_status: "failed",
          email_delivery_error: "Resend network error",
        })
        .eq("id", ticket.id);
      return jsonResponse({ emailed: false, reason: "provider_error" }, 502);
    }
  }

  await adminClient
    .from("support_tickets")
    .update({
      email_delivery_status: "failed",
      email_delivery_error: "Gmail bridge failed",
    })
    .eq("id", ticket.id);
  return jsonResponse({ emailed: false, reason: "provider_error" }, 502);
});
