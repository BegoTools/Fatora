import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const TICKET_REF_RE = /^FAT-SUP-[A-Z0-9-]+$/i;
const HOURLY_EMAIL_LIMIT = 5;
const DAILY_EMAIL_LIMIT = 15;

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
  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ emailed: false, reason: "server_misconfigured" }, 500);
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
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
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return jsonResponse({ emailed: false, reason: "unauthorized" }, 401);
  }

  let body: { ticketRef?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ emailed: false, reason: "invalid_json" }, 400);
  }

  const ticketRef = typeof body?.ticketRef === "string" ? body.ticketRef.trim() : "";
  if (!TICKET_REF_RE.test(ticketRef)) {
    return jsonResponse({ emailed: false, reason: "invalid_ticket_ref" }, 400);
  }

  const { data: ticket, error: ticketError } = await supabase
    .from("support_tickets")
    .select(
      "ticket_ref, install_id, category, subject, description, app_version, platform, channel, incident_ref, diagnostics, created_at",
    )
    .eq("ticket_ref", ticketRef)
    .eq("reporter_user_id", user.id)
    .maybeSingle();

  if (ticketError || !ticket) {
    return jsonResponse({ emailed: false, reason: "ticket_not_found" }, 404);
  }

  const now = Date.now();
  const oneHourAgoIso = new Date(now - 60 * 60 * 1000).toISOString();
  const oneDayAgoIso = new Date(now - 24 * 60 * 60 * 1000).toISOString();

  const [hourlyCountRes, dailyCountRes] = await Promise.all([
    supabase
      .from("support_tickets")
      .select("id", { count: "exact", head: true })
      .eq("reporter_user_id", user.id)
      .gte("created_at", oneHourAgoIso),
    supabase
      .from("support_tickets")
      .select("id", { count: "exact", head: true })
      .eq("reporter_user_id", user.id)
      .gte("created_at", oneDayAgoIso),
  ]);

  if (
    (hourlyCountRes.count ?? 0) > HOURLY_EMAIL_LIMIT ||
    (dailyCountRes.count ?? 0) > DAILY_EMAIL_LIMIT
  ) {
    return jsonResponse({ emailed: false, reason: "rate_limited" }, 202);
  }

  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  if (!resendApiKey) {
    return jsonResponse({ emailed: false, reason: "email_not_configured" }, 200);
  }

  const ownerEmail = Deno.env.get("SUPPORT_OWNER_EMAIL") || "ahmed.mabrouk.dev@gmail.com";
  const fromEmail = Deno.env.get("SUPPORT_FROM_EMAIL") || "Fatora Support <onboarding@resend.dev>";

  const safeSubject = sanitizeHeaderText(`[Fatora Support][${ticket.ticket_ref}] ${ticket.subject}`);
  const senderEmail = user.email || "unknown";
  const diagnosticsJson = JSON.stringify(ticket.diagnostics ?? {}, null, 2);

  const html = `
    <div dir="rtl" style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:640px;margin:0 auto;padding:20px;background:#f8fafc;color:#0f172a;">
      <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">
        <h2 style="margin:0 0 12px;color:#00355f;">طلب دعم جديد — Fatora</h2>
        <p style="margin:0 0 16px;color:#475569;font-size:14px;">تم إرسال هذا البلاغ تلقائيًا من داخل التطبيق.</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
          <tr><td style="padding:6px 0;color:#64748b;width:140px;">رقم الطلب:</td><td style="padding:6px 0;font-family:monospace;font-weight:700;">${escapeHtml(ticket.ticket_ref)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">التصنيف:</td><td style="padding:6px 0;">${escapeHtml(ticket.category)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">بريد المرسل:</td><td style="padding:6px 0;direction:ltr;text-align:right;">${escapeHtml(senderEmail)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">الإصدار والمنصة:</td><td style="padding:6px 0;font-family:monospace;direction:ltr;text-align:right;">v${escapeHtml(ticket.app_version)} | ${escapeHtml(ticket.platform)} | ${escapeHtml(ticket.channel)}</td></tr>
          <tr><td style="padding:6px 0;color:#64748b;">معرّف التثبيت:</td><td style="padding:6px 0;font-family:monospace;direction:ltr;text-align:right;">${escapeHtml(ticket.install_id)}</td></tr>
          ${ticket.incident_ref ? `<tr><td style="padding:6px 0;color:#64748b;">مرجع التحديث:</td><td style="padding:6px 0;font-family:monospace;direction:ltr;text-align:right;">${escapeHtml(ticket.incident_ref)}</td></tr>` : ""}
        </table>
        <div style="border-top:1px solid #e2e8f0;padding-top:14px;margin-bottom:14px;">
          <div style="font-size:13px;color:#64748b;margin-bottom:4px;">الموضوع:</div>
          <div style="font-size:15px;font-weight:700;margin-bottom:12px;">${escapeHtml(ticket.subject)}</div>
          <div style="font-size:13px;color:#64748b;margin-bottom:4px;">التفاصيل:</div>
          <div style="white-space:pre-wrap;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;font-size:14px;line-height:1.6;">${escapeHtml(ticket.description)}</div>
        </div>
        <div style="border-top:1px solid #e2e8f0;padding-top:14px;">
          <div style="font-size:12px;color:#64748b;margin-bottom:6px;">البيانات الفنية المرفقة:</div>
          <pre dir="ltr" style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;font-size:12px;overflow-x:auto;margin:0;">${escapeHtml(diagnosticsJson)}</pre>
        </div>
      </div>
    </div>
  `.trim();

  const text = [
    `New Support Ticket — Fatora`,
    `Ticket Ref: ${ticket.ticket_ref}`,
    `Category: ${ticket.category}`,
    `Reporter: ${senderEmail}`,
    `App: v${ticket.app_version} | ${ticket.platform} | ${ticket.channel}`,
    `Install ID: ${ticket.install_id}`,
    ticket.incident_ref ? `Incident Ref: ${ticket.incident_ref}` : null,
    `Created At: ${ticket.created_at}`,
    ``,
    `Subject: ${ticket.subject}`,
    ``,
    `Description:`,
    ticket.description,
    ``,
    `Diagnostics:`,
    diagnosticsJson,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  const payload: Record<string, unknown> = {
    from: fromEmail,
    to: [ownerEmail],
    subject: safeSubject,
    html,
    text,
  };
  if (user.email) {
    payload.reply_to = user.email;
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
      return jsonResponse({ emailed: false, reason: "provider_error" }, 502);
    }

    const resendData = await resendRes.json();
    return jsonResponse({ emailed: true, id: resendData?.id ?? null }, 200);
  } catch {
    return jsonResponse({ emailed: false, reason: "provider_error" }, 502);
  }
});
