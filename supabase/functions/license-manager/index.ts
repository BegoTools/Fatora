import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { issueTeamTrial } from "./trial.ts";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-fatora-admin-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const LICENSE_SIGNING_SECRET = "fatora_erp_license_signing_v1";
const LEGACY_LICENSE_SIGNING_SECRET = "easy_store_license_signing_v1";
const LIFETIME_COMPAT_EXPIRY = "2099-12-31T23:59:59.000Z";
const SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type LicenseScope = "device" | "team" | "unbound";
type LicenseStatus = "issued" | "active" | "suspended" | "revoked" | "expired";

interface LicenseRow {
  id: string;
  key_code: string;
  signed_token: string | null;
  scope: LicenseScope;
  status: LicenseStatus;
  customer_label: string;
  customer_phone: string | null;
  notes: string | null;
  is_lifetime: boolean;
  expires_at: string | null;
  max_devices: number;
  bound_device_fingerprint: string | null;
  bound_team_id: string | null;
  activated_at: string | null;
  last_seen_at: string | null;
  open_count: number;
  last_ip: string | null;
  last_country: string | null;
  last_region: string | null;
  last_city: string | null;
  last_lat: number | null;
  last_lon: number | null;
  last_isp: string | null;
  last_hostname: string | null;
  last_os: string | null;
  last_app_version: string | null;
  last_user_email: string | null;
  revoked_reason: string | null;
  created_at: string;
  updated_at: string;
}

interface GeoInfo {
  ip: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  isp: string | null;
}

interface SignedLicensePayload {
  device?: string;
  teamId?: string;
  scope?: LicenseScope;
  keyId?: string;
  customerName: string;
  issuedAt: string;
  expiryAt: string | null;
  lifetime?: boolean;
  type: "license";
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function cleanText(val: unknown, maxLen = 256): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function isUuid(val: unknown): val is string {
  return typeof val === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signHmacHex(message: string, secret = LICENSE_SIGNING_SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function decodeBase64Utf8(b64: string): string | null {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyAndDecodeSignedToken(token: string): Promise<{ ok: true; payload: SignedLicensePayload } | { ok: false; error: string }> {
  const trimmed = token.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0 || dot >= trimmed.length - 1) {
    return { ok: false, error: "صيغة المفتاح غير صحيحة" };
  }
  const b64 = trimmed.slice(0, dot);
  const sig = trimmed.slice(dot + 1).toLowerCase();
  const decoded = decodeBase64Utf8(b64);
  if (!decoded) {
    return { ok: false, error: "تعذّر فك ترميز المفتاح" };
  }

  const expectedNew = await signHmacHex(decoded, LICENSE_SIGNING_SECRET);
  const expectedLegacy = await signHmacHex(decoded, LEGACY_LICENSE_SIGNING_SECRET);
  if (!constantTimeEq(expectedNew, sig) && !constantTimeEq(expectedLegacy, sig)) {
    return { ok: false, error: "التوقيع غير صالح" };
  }

  try {
    const parsed = JSON.parse(decoded) as SignedLicensePayload;
    if (parsed?.type !== "license") {
      return { ok: false, error: "نوع المفتاح غير مدعوم" };
    }
    return { ok: true, payload: parsed };
  } catch {
    return { ok: false, error: "بيانات المفتاح تالفة" };
  }
}

async function buildSignedTokenFromRow(row: LicenseRow, boundDevice?: string | null, boundTeamId?: string | null): Promise<string> {
  const payload: SignedLicensePayload = {
    type: "license",
    scope: row.scope,
    keyId: row.key_code,
    customerName: row.customer_label,
    issuedAt: row.activated_at || row.created_at || new Date().toISOString(),
    lifetime: row.is_lifetime,
    expiryAt: row.is_lifetime ? LIFETIME_COMPAT_EXPIRY : (row.expires_at || LIFETIME_COMPAT_EXPIRY),
  };
  if (row.scope === "team" && (boundTeamId || row.bound_team_id)) {
    payload.teamId = (boundTeamId || row.bound_team_id) ?? undefined;
  } else if (boundDevice || row.bound_device_fingerprint) {
    payload.device = (boundDevice || row.bound_device_fingerprint) ?? undefined;
  }
  const payloadStr = JSON.stringify(payload);
  const b64 = encodeBase64Utf8(payloadStr);
  const sig = await signHmacHex(payloadStr, LICENSE_SIGNING_SECRET);
  return `${b64}.${sig}`;
}

function generateShortKeyCode(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes).map((b) => SHORT_CODE_ALPHABET[b % SHORT_CODE_ALPHABET.length]);
  return `FTR-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}`;
}

function extractClientIp(req: Request): string | null {
  const cf = cleanText(req.headers.get("cf-connecting-ip"), 64);
  if (cf) return cf;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = cleanText(xff.split(",")[0], 64);
    if (first) return first;
  }
  const realIp = cleanText(req.headers.get("x-real-ip"), 64);
  return realIp;
}

function isPrivateOrLocalIp(ip: string): boolean {
  if (ip === "::1" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (ip.startsWith("127.") || ip.startsWith("10.") || ip.startsWith("192.168.")) return true;
  const m = /^172\.(\d+)\./.exec(ip);
  if (m) {
    const oct = Number(m[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

async function resolveGeo(req: Request): Promise<GeoInfo> {
  const ip = extractClientIp(req);
  const cfCountry = cleanText(req.headers.get("cf-ipcountry"), 64);
  const cfRegion = cleanText(req.headers.get("cf-region"), 128);
  const cfCity = cleanText(req.headers.get("cf-ipcity"), 128);
  const cfLatRaw = Number(req.headers.get("cf-iplatitude"));
  const cfLonRaw = Number(req.headers.get("cf-iplongitude"));

  const geo: GeoInfo = {
    ip,
    country: cfCountry && cfCountry !== "XX" ? cfCountry : null,
    region: cfRegion,
    city: cfCity,
    lat: Number.isFinite(cfLatRaw) && cfLatRaw !== 0 ? cfLatRaw : null,
    lon: Number.isFinite(cfLonRaw) && cfLonRaw !== 0 ? cfLonRaw : null,
    isp: null,
  };

  if (!ip || isPrivateOrLocalIp(ip) || (geo.country && geo.city)) {
    return geo;
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2200);
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data?.success !== false) {
        geo.country = geo.country || cleanText(data.country, 80);
        geo.region = geo.region || cleanText(data.region, 80);
        geo.city = geo.city || cleanText(data.city, 80);
        if (geo.lat === null && typeof data.latitude === "number") geo.lat = data.latitude;
        if (geo.lon === null && typeof data.longitude === "number") geo.lon = data.longitude;
        geo.isp = cleanText(data.connection?.isp || data.connection?.org, 120);
        return geo;
      }
    }
  } catch {
    /* non-blocking geo fallback */
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city,lat,lon,isp`,
      { signal: ctrl.signal },
    );
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data?.status === "success") {
        geo.country = geo.country || cleanText(data.country, 80);
        geo.region = geo.region || cleanText(data.regionName, 80);
        geo.city = geo.city || cleanText(data.city, 80);
        if (geo.lat === null && typeof data.lat === "number") geo.lat = data.lat;
        if (geo.lon === null && typeof data.lon === "number") geo.lon = data.lon;
        geo.isp = geo.isp || cleanText(data.isp, 120);
      }
    }
  } catch {
    /* ignore geo errors */
  }

  return geo;
}

async function resolveOptionalCallerUser(req: Request, serviceClient: SupabaseClient): Promise<{ userId: string | null; email: string | null }> {
  const auth = req.headers.get("authorization");
  if (!auth || !auth.toLowerCase().startsWith("bearer ")) {
    return { userId: null, email: null };
  }
  const jwt = auth.slice(7).trim();
  if (!jwt || jwt.startsWith("sb_")) {
    return { userId: null, email: null };
  }
  try {
    const { data, error } = await serviceClient.auth.getUser(jwt);
    if (error || !data?.user) return { userId: null, email: null };
    return { userId: data.user.id, email: data.user.email || null };
  } catch {
    return { userId: null, email: null };
  }
}

async function verifyAdminAccess(req: Request, serviceClient: SupabaseClient): Promise<{ ok: true; actor: string } | { ok: false }> {
  const adminToken = cleanText(req.headers.get("x-fatora-admin-token"), 256);
  if (adminToken) {
    const tokenHash = await sha256Hex(adminToken);
    const { data, error } = await serviceClient.rpc("verify_license_admin_token", {
      p_token_hash: tokenHash,
    });

    if (!error && typeof data === "string" && data.length > 0) {
      return { ok: true, actor: `token:${data}` };
    }
  }

  const caller = await resolveOptionalCallerUser(req, serviceClient);
  if (caller.email) {
    const { data, error } = await serviceClient.rpc("is_email_platform_admin", {
      p_email: caller.email,
    });

    if (!error && data === true) {
      return { ok: true, actor: caller.email };
    }
  }

  return { ok: false };
}

async function logEvent(
  serviceClient: SupabaseClient,
  params: {
    licenseId?: string | null;
    keyCode: string;
    eventType: string;
    deviceFingerprint?: string | null;
    teamId?: string | null;
    userEmail?: string | null;
    hostname?: string | null;
    osInfo?: string | null;
    appVersion?: string | null;
    geo?: GeoInfo;
    details?: string | null;
  },
) {
  await serviceClient.from("license_events").insert({
    license_id: params.licenseId ?? null,
    key_code: params.keyCode,
    event_type: params.eventType,
    device_fingerprint: params.deviceFingerprint ?? null,
    team_id: isUuid(params.teamId) ? params.teamId : null,
    user_email: params.userEmail ?? null,
    hostname: params.hostname ?? null,
    os_info: params.osInfo ?? null,
    app_version: params.appVersion ?? null,
    ip_address: params.geo?.ip ?? null,
    country: params.geo?.country ?? null,
    region: params.geo?.region ?? null,
    city: params.geo?.city ?? null,
    latitude: params.geo?.lat ?? null,
    longitude: params.geo?.lon ?? null,
    isp: params.geo?.isp ?? null,
    details: params.details ?? null,
  });
}

async function findLicenseByInput(
  serviceClient: SupabaseClient,
  rawKey: string | null,
  signedToken: string | null,
): Promise<{ row: LicenseRow | null; decoded: SignedLicensePayload | null }> {
  const keyClean = cleanText(rawKey, 4096);
  const tokenClean = cleanText(signedToken, 8192);
  let decoded: SignedLicensePayload | null = null;

  const candidateSigned = tokenClean || (keyClean && keyClean.includes(".") ? keyClean : null);
  if (candidateSigned) {
    const check = await verifyAndDecodeSignedToken(candidateSigned);
    if (check.ok) {
      decoded = check.payload;
    }
  }

  if (keyClean && /^FTR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(keyClean)) {
    const { data } = await serviceClient
      .from("license_keys")
      .select("*")
      .eq("key_code", keyClean.toUpperCase())
      .maybeSingle();
    if (data) return { row: data as LicenseRow, decoded };
  }

  if (decoded?.keyId) {
    const { data } = await serviceClient
      .from("license_keys")
      .select("*")
      .eq("key_code", decoded.keyId.toUpperCase())
      .maybeSingle();
    if (data) return { row: data as LicenseRow, decoded };
  }

  if (candidateSigned) {
    const { data } = await serviceClient
      .from("license_keys")
      .select("*")
      .eq("signed_token", candidateSigned)
      .maybeSingle();
    if (data) return { row: data as LicenseRow, decoded };
  }

  return { row: null, decoded };
}

function isRowExpired(row: LicenseRow): boolean {
  if (row.is_lifetime) return false;
  if (!row.expires_at) return false;
  const expMs = Date.parse(row.expires_at);
  return Number.isFinite(expMs) && Date.now() > expMs;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ ok: false, error: "Missing Supabase service configuration" }, 500);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const action = cleanText(body.action, 64) || "";

  // ── Admin routes ────────────────────────────────────────────────────────
  if (action.startsWith("admin_")) {
    const admin = await verifyAdminAccess(req, serviceClient);
    if (!admin.ok) {
      return jsonResponse({ ok: false, error: "غير مصرح — رمز الإدارة غير صحيح" }, 401);
    }

    if (action === "admin_health") {
      return jsonResponse({
        ok: true,
        actor: admin.actor,
        serverTimeUtc: new Date().toISOString(),
      });
    }

    if (action === "admin_list_licenses") {
      const { data, error } = await serviceClient
        .from("license_keys")
        .select("*")
        .order("last_seen_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      return jsonResponse({ ok: true, licenses: data || [] });
    }

    if (action === "admin_list_events") {
      const licenseId = cleanText(body.licenseId, 64);
      const keyCode = cleanText(body.keyCode, 64);
      const limit = Math.min(500, Math.max(20, Number(body.limit) || 200));

      let q = serviceClient
        .from("license_events")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (licenseId && isUuid(licenseId)) {
        q = q.eq("license_id", licenseId);
      } else if (keyCode) {
        q = q.eq("key_code", keyCode.toUpperCase());
      }
      const { data, error } = await q;
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      return jsonResponse({ ok: true, events: data || [] });
    }

    if (action === "admin_list_teams") {
      const { data: teams, error: tErr } = await serviceClient
        .from("teams")
        .select("id, name, owner_id, created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (tErr) return jsonResponse({ ok: false, error: tErr.message }, 500);

      const { data: members } = await serviceClient
        .from("team_members")
        .select("team_id, name, email, role, status");

      const membersByTeam = new Map<string, Array<Record<string, unknown>>>();
      for (const m of members || []) {
        const list = membersByTeam.get(m.team_id) || [];
        list.push(m);
        membersByTeam.set(m.team_id, list);
      }

      const enriched = (teams || []).map((t) => {
        const teamMembers = membersByTeam.get(t.id) || [];
        const owner = teamMembers.find((m) => m.role === "owner") || teamMembers[0] || null;
        return {
          id: t.id,
          name: t.name,
          ownerEmail: owner?.email || null,
          ownerName: owner?.name || null,
          memberCount: teamMembers.length,
          createdAt: t.created_at,
        };
      });

      return jsonResponse({ ok: true, teams: enriched });
    }

    if (action === "admin_create_license") {
      const scopeRaw = cleanText(body.scope, 20) || "unbound";
      const scope: LicenseScope = scopeRaw === "device" || scopeRaw === "team" ? scopeRaw : "unbound";
      const customerLabel = cleanText(body.customerLabel, 140) || "عميل جديد";
      const customerPhone = cleanText(body.customerPhone, 64);
      const notes = cleanText(body.notes, 500);
      const isLifetime = body.isLifetime !== false;
      const expiresAtRaw = cleanText(body.expiresAt, 64);
      let expiresAt: string | null = null;
      if (!isLifetime) {
        if (!expiresAtRaw || Number.isNaN(Date.parse(expiresAtRaw))) {
          return jsonResponse({ ok: false, error: "تاريخ انتهاء الصلاحية غير صالح" }, 400);
        }
        expiresAt = new Date(expiresAtRaw).toISOString();
      }

      const deviceFp = cleanText(body.deviceFingerprint, 128);
      const teamId = cleanText(body.teamId, 64);
      if (scope === "device" && !deviceFp) {
        return jsonResponse({ ok: false, error: "يجب إدخال بصمة الجهاز لنطاق الجهاز المحدد" }, 400);
      }
      if (scope === "team" && teamId && !isUuid(teamId)) {
        return jsonResponse({ ok: false, error: "معرّف الفريق (Team ID) غير صالح" }, 400);
      }

      const keyCode = generateShortKeyCode();
      const maxDevices = scope === "team" ? Math.max(10, Number(body.maxDevices) || 50) : 1;

      const { data: inserted, error: insErr } = await serviceClient
        .from("license_keys")
        .insert({
          key_code: keyCode,
          scope,
          status: "issued",
          customer_label: customerLabel,
          customer_phone: customerPhone,
          notes,
          is_lifetime: isLifetime,
          expires_at: expiresAt,
          max_devices: maxDevices,
          bound_device_fingerprint: scope === "device" ? deviceFp : null,
          bound_team_id: scope === "team" && teamId ? teamId : null,
        })
        .select("*")
        .single();

      if (insErr || !inserted) {
        return jsonResponse({ ok: false, error: insErr?.message || "Failed to insert license" }, 500);
      }

      const row = inserted as LicenseRow;
      let signedToken: string | null = null;
      if (scope === "device" || (scope === "team" && row.bound_team_id)) {
        signedToken = await buildSignedTokenFromRow(row, row.bound_device_fingerprint, row.bound_team_id);
        await serviceClient.from("license_keys").update({ signed_token: signedToken }).eq("id", row.id);
        row.signed_token = signedToken;
      }

      await logEvent(serviceClient, {
        licenseId: row.id,
        keyCode: row.key_code,
        eventType: "issued",
        deviceFingerprint: row.bound_device_fingerprint,
        teamId: row.bound_team_id,
        details: `Issued ${scope} ${isLifetime ? "lifetime" : "timed"} key by ${admin.actor}`,
      });

      return jsonResponse({ ok: true, license: row });
    }

    if (action === "admin_update_license") {
      const id = cleanText(body.id, 64);
      if (!isUuid(id)) return jsonResponse({ ok: false, error: "Invalid license id" }, 400);
      const { data: existing, error: exErr } = await serviceClient.from("license_keys").select("*").eq("id", id).single();
      if (exErr || !existing) return jsonResponse({ ok: false, error: "License not found" }, 404);
      const oldRow = existing as LicenseRow;

      const patch: Record<string, unknown> = {};
      const changes: string[] = [];

      const newLabel = cleanText(body.customerLabel, 140);
      if (newLabel && newLabel !== oldRow.customer_label) {
        patch.customer_label = newLabel;
        changes.push(`renamed:${oldRow.customer_label}->${newLabel}`);
      }
      if ("customerPhone" in body) patch.customer_phone = cleanText(body.customerPhone, 64);
      if ("notes" in body) patch.notes = cleanText(body.notes, 500);

      let extended = false;
      if ("isLifetime" in body) {
        const isLife = Boolean(body.isLifetime);
        patch.is_lifetime = isLife;
        if (isLife) {
          patch.expires_at = null;
          if (oldRow.status === "expired") patch.status = "active";
          extended = true;
        } else if ("expiresAt" in body && cleanText(body.expiresAt, 64)) {
          const dt = new Date(String(body.expiresAt)).toISOString();
          patch.expires_at = dt;
          if (oldRow.status === "expired" && Date.parse(dt) > Date.now()) patch.status = "active";
          extended = true;
        }
      }

      const { data: updated, error: upErr } = await serviceClient
        .from("license_keys")
        .update(patch)
        .eq("id", id)
        .select("*")
        .single();
      if (upErr || !updated) return jsonResponse({ ok: false, error: upErr?.message || "Update failed" }, 500);

      const nextRow = updated as LicenseRow;
      if (nextRow.bound_device_fingerprint || nextRow.bound_team_id) {
        const refreshedToken = await buildSignedTokenFromRow(
          nextRow,
          nextRow.bound_device_fingerprint,
          nextRow.bound_team_id,
        );
        await serviceClient.from("license_keys").update({ signed_token: refreshedToken }).eq("id", id);
        nextRow.signed_token = refreshedToken;
      }

      await logEvent(serviceClient, {
        licenseId: nextRow.id,
        keyCode: nextRow.key_code,
        eventType: extended ? "extended" : "renamed",
        details: changes.join("; ") || (extended ? "Updated validity / lifetime" : `Updated by ${admin.actor}`),
      });

      return jsonResponse({ ok: true, license: nextRow });
    }

    if (action === "admin_set_status") {
      const id = cleanText(body.id, 64);
      const nextStatus = cleanText(body.status, 24);
      const reason = cleanText(body.reason, 300);
      if (!isUuid(id) || !nextStatus || !["active", "suspended", "revoked"].includes(nextStatus)) {
        return jsonResponse({ ok: false, error: "Invalid status update payload" }, 400);
      }

      const { data: existing, error: exErr } = await serviceClient.from("license_keys").select("*").eq("id", id).single();
      if (exErr || !existing) return jsonResponse({ ok: false, error: "License not found" }, 404);
      const row = existing as LicenseRow;

      const resolvedStatus = nextStatus === "active" && !row.activated_at ? "issued" : nextStatus;
      const { data: updated, error: upErr } = await serviceClient
        .from("license_keys")
        .update({
          status: resolvedStatus,
          revoked_reason: nextStatus === "active" ? null : reason,
        })
        .eq("id", id)
        .select("*")
        .single();
      if (upErr) return jsonResponse({ ok: false, error: upErr.message }, 500);

      const eventType = nextStatus === "suspended" ? "suspended" : nextStatus === "revoked" ? "revoked" : "reactivated";
      await logEvent(serviceClient, {
        licenseId: id,
        keyCode: row.key_code,
        eventType,
        details: reason ? `${eventType} (${reason}) by ${admin.actor}` : `${eventType} by ${admin.actor}`,
      });

      return jsonResponse({ ok: true, license: updated });
    }

    if (action === "admin_reset_binding") {
      const id = cleanText(body.id, 64);
      if (!isUuid(id)) return jsonResponse({ ok: false, error: "Invalid license id" }, 400);
      const { data: existing, error: exErr } = await serviceClient.from("license_keys").select("*").eq("id", id).single();
      if (exErr || !existing) return jsonResponse({ ok: false, error: "License not found" }, 404);
      const row = existing as LicenseRow;

      const nextScope: LicenseScope = row.scope === "device" ? "unbound" : row.scope;
      const { data: updated, error: upErr } = await serviceClient
        .from("license_keys")
        .update({
          scope: nextScope,
          status: "issued",
          bound_device_fingerprint: null,
          bound_team_id: null,
          signed_token: null,
        })
        .eq("id", id)
        .select("*")
        .single();
      if (upErr) return jsonResponse({ ok: false, error: upErr.message }, 500);

      await logEvent(serviceClient, {
        licenseId: id,
        keyCode: row.key_code,
        eventType: "device_reset",
        details: `Binding cleared by ${admin.actor} (previous device: ${row.bound_device_fingerprint || row.bound_team_id || "none"})`,
      });

      return jsonResponse({ ok: true, license: updated });
    }

    if (action === "admin_delete_license") {
      const id = cleanText(body.id, 64);
      if (!isUuid(id)) return jsonResponse({ ok: false, error: "Invalid license id" }, 400);
      const { error } = await serviceClient.from("license_keys").delete().eq("id", id);
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ ok: false, error: `Unknown admin action: ${action}` }, 400);
  }

  // ── Customer App Routes: activate & heartbeat ───────────────────────────
  const caller = await resolveOptionalCallerUser(req, serviceClient);
  const deviceFp = cleanText(body.deviceFingerprint, 128);
  const teamId = cleanText(body.teamId, 64);
  if (action === "trial") {
    if (!caller.userId) {
      return jsonResponse({ ok: false, reason: "auth_required", error: "Authentication session expired or missing" }, 401);
    }
    if (!isUuid(teamId)) {
      return jsonResponse({ ok: false, reason: "invalid_team", error: "Invalid team identifier" }, 400);
    }
    const member = await serviceClient.from("team_members").select("id, status")
      .eq("team_id", teamId).eq("user_id", caller.userId).maybeSingle();
    if (member.error) return jsonResponse({ ok: false, reason: "service_unavailable" }, 503);
    if (!member.data || (member.data.status != null && member.data.status !== "active")) {
      return jsonResponse({ ok: false, reason: "membership_denied" }, 403);
    }
    const team = await serviceClient.from("teams").select("created_at").eq("id", teamId).single();
    if (team.error || !team.data?.created_at) return jsonResponse({ ok: false, reason: "service_unavailable" }, 503);
    try {
      const result = await issueTeamTrial(teamId, team.data.created_at, Deno.env.get("TRIAL_PRIVATE_KEY"));
      return jsonResponse({ ok: true, ...result });
    } catch {
      return jsonResponse({ ok: false, reason: "service_unavailable" }, 503);
    }
  }
  const geo = await resolveGeo(req);
  const hostname = cleanText(body.hostname, 128);
  const osInfo = cleanText(body.osInfo, 128);
  const appVersion = cleanText(body.appVersion, 64);
  const userEmail = caller.email || cleanText(body.userEmail, 160);

  if (action === "activate") {
    const rawKey = cleanText(body.key, 8192);
    if (!rawKey) {
      return jsonResponse({ ok: false, error: "أدخل مفتاح التفعيل أولاً" }, 400);
    }

    const foundLicense = await findLicenseByInput(serviceClient, rawKey, rawKey.includes(".") ? rawKey : null);
    let row = foundLicense.row;
    const decoded = foundLicense.decoded;

    // If a valid offline HMAC key was generated previously without DB entry, auto-register it for tracking
    if (!row && decoded) {
      const generatedCode = decoded.keyId || generateShortKeyCode();
      const scope: LicenseScope = decoded.scope === "team" || decoded.teamId ? "team" : "device";
      const isLifetime = Boolean(decoded.lifetime) || !decoded.expiryAt || String(decoded.expiryAt).startsWith("2099-");
      const { data: registered } = await serviceClient
        .from("license_keys")
        .insert({
          key_code: generatedCode,
          signed_token: rawKey,
          scope,
          status: "issued",
          customer_label: decoded.customerName || "عميل مستورد",
          is_lifetime: isLifetime,
          expires_at: isLifetime ? null : decoded.expiryAt,
          max_devices: scope === "team" ? 50 : 1,
          bound_device_fingerprint: scope === "device" ? (decoded.device || deviceFp) : null,
          bound_team_id: scope === "team" ? (decoded.teamId || (isUuid(teamId) ? teamId : null)) : null,
        })
        .select("*")
        .single();
      if (registered) row = registered as LicenseRow;
    }

    if (!row) {
      await logEvent(serviceClient, {
        keyCode: rawKey.slice(0, 64),
        eventType: "denied",
        deviceFingerprint: deviceFp,
        teamId,
        userEmail,
        hostname,
        osInfo,
        appVersion,
        geo,
        details: "Unknown license key attempted activation",
      });
      return jsonResponse({ ok: false, error: "مفتاح التفعيل غير موجود أو غير صحيح" }, 404);
    }

    if (row.status === "suspended" || row.status === "revoked") {
      await logEvent(serviceClient, {
        licenseId: row.id,
        keyCode: row.key_code,
        eventType: "denied",
        deviceFingerprint: deviceFp,
        teamId,
        userEmail,
        hostname,
        osInfo,
        appVersion,
        geo,
        details: `Denied activation because status=${row.status}`,
      });
      const reasonSuffix = row.revoked_reason ? ` (${row.revoked_reason})` : "";
      return jsonResponse({
        ok: false,
        status: row.status,
        error:
          row.status === "suspended"
            ? `تم إيقاف هذا الترخيص مؤقتًا من الإدارة${reasonSuffix}`
            : `تم إلغاء هذا الترخيص نهائيًا${reasonSuffix}`,
      }, 403);
    }

    if (row.status === "expired" || isRowExpired(row)) {
      if (row.status !== "expired") {
        await serviceClient.from("license_keys").update({ status: "expired" }).eq("id", row.id);
      }
      await logEvent(serviceClient, {
        licenseId: row.id,
        keyCode: row.key_code,
        eventType: "denied",
        deviceFingerprint: deviceFp,
        teamId,
        userEmail,
        hostname,
        osInfo,
        appVersion,
        geo,
        details: "License expired",
      });
      return jsonResponse({ ok: false, status: "expired", error: "انتهت صلاحية هذا المفتاح" }, 403);
    }

    // Enforce scope binding
    let finalDevice = row.bound_device_fingerprint;
    let finalTeam = row.bound_team_id;

    if (row.scope === "team") {
      if (!teamId || !isUuid(teamId)) {
        return jsonResponse({ ok: false, error: "مفتاح الفريق يتطلب تسجيل الدخول بحساب الفريق أولاً" }, 400);
      }
      if (row.bound_team_id && row.bound_team_id !== teamId) {
        await logEvent(serviceClient, {
          licenseId: row.id,
          keyCode: row.key_code,
          eventType: "denied",
          deviceFingerprint: deviceFp,
          teamId,
          userEmail,
          hostname,
          osInfo,
          appVersion,
          geo,
          details: `Team mismatch: bound=${row.bound_team_id}, attempted=${teamId}`,
        });
        return jsonResponse({ ok: false, error: "هذا المفتاح مخصص لفريق آخر" }, 403);
      }
      finalTeam = row.bound_team_id || teamId;
      finalDevice = deviceFp || row.bound_device_fingerprint;
    } else if (row.scope === "device") {
      if (!deviceFp || (row.bound_device_fingerprint && row.bound_device_fingerprint !== deviceFp)) {
        await logEvent(serviceClient, {
          licenseId: row.id,
          keyCode: row.key_code,
          eventType: "denied",
          deviceFingerprint: deviceFp,
          teamId,
          userEmail,
          hostname,
          osInfo,
          appVersion,
          geo,
          details: `Device mismatch: bound=${row.bound_device_fingerprint}, attempted=${deviceFp}`,
        });
        return jsonResponse({ ok: false, error: "هذا المفتاح مرتبط بجهاز آخر بالفعل" }, 403);
      }
      finalDevice = row.bound_device_fingerprint || deviceFp;
    } else {
      // unbound: auto-bind to first activating device
      if (!deviceFp) {
        return jsonResponse({ ok: false, error: "تعذّر قراءة بصمة الجهاز للتفعيل" }, 400);
      }
      if (row.bound_device_fingerprint && row.bound_device_fingerprint !== deviceFp) {
        await logEvent(serviceClient, {
          licenseId: row.id,
          keyCode: row.key_code,
          eventType: "denied",
          deviceFingerprint: deviceFp,
          teamId,
          userEmail,
          hostname,
          osInfo,
          appVersion,
          geo,
          details: `Unbound key already claimed by ${row.bound_device_fingerprint}`,
        });
        return jsonResponse({ ok: false, error: "هذا المفتاح تم تفعيله بالفعل على جهاز آخر" }, 403);
      }
      finalDevice = deviceFp;
    }

    const nowIso = new Date().toISOString();
    const signedToken = await buildSignedTokenFromRow(row, finalDevice, finalTeam);
    const { data: updated, error: upErr } = await serviceClient
      .from("license_keys")
      .update({
        status: "active",
        signed_token: signedToken,
        bound_device_fingerprint: finalDevice,
        bound_team_id: finalTeam,
        activated_at: row.activated_at || nowIso,
        last_seen_at: nowIso,
        open_count: (row.open_count || 0) + 1,
        last_ip: geo.ip,
        last_country: geo.country,
        last_region: geo.region,
        last_city: geo.city,
        last_lat: geo.lat,
        last_lon: geo.lon,
        last_isp: geo.isp,
        last_hostname: hostname,
        last_os: osInfo,
        last_app_version: appVersion,
        last_user_email: userEmail,
        revoked_reason: null,
      })
      .eq("id", row.id)
      .select("*")
      .single();

    if (upErr || !updated) {
      return jsonResponse({ ok: false, error: upErr?.message || "Activation update failed" }, 500);
    }

    await logEvent(serviceClient, {
      licenseId: row.id,
      keyCode: row.key_code,
      eventType: "activated",
      deviceFingerprint: deviceFp,
      teamId: finalTeam,
      userEmail,
      hostname,
      osInfo,
      appVersion,
      geo,
      details: `Activated (${row.scope})`,
    });

    return jsonResponse({
      ok: true,
      keyCode: row.key_code,
      scope: row.scope,
      customerLabel: row.customer_label,
      isLifetime: row.is_lifetime,
      expiresAt: row.expires_at,
      activatedAt: (updated as LicenseRow).activated_at,
      boundTeamId: finalTeam,
      signedToken,
    });
  }

  if (action === "heartbeat") {
    const keyCode = cleanText(body.keyCode, 64);
    const signedToken = cleanText(body.signedToken, 8192);
    const recordOpen = body.recordOpen !== false;

    const foundHeartbeat = await findLicenseByInput(serviceClient, keyCode, signedToken);
    let row = foundHeartbeat.row;

    // Fallback lookup by active bound team or device if client didn't send keyCode
    if (!row && isUuid(teamId)) {
      const { data } = await serviceClient
        .from("license_keys")
        .select("*")
        .eq("bound_team_id", teamId)
        .eq("scope", "team")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) row = data as LicenseRow;
    }
    if (!row && deviceFp) {
      const { data } = await serviceClient
        .from("license_keys")
        .select("*")
        .eq("bound_device_fingerprint", deviceFp)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) row = data as LicenseRow;
    }

    if (!row) {
      return jsonResponse({ ok: true, registered: false });
    }

    const nowIso = new Date().toISOString();
    let effectiveStatus: LicenseStatus = row.status;
    if (effectiveStatus === "active" && isRowExpired(row)) {
      effectiveStatus = "expired";
    }

    // Check if binding was reset by admin or device/team no longer matches
    const bindingMismatch =
      (row.status === "issued" && !row.bound_device_fingerprint && !row.bound_team_id) ||
      (row.scope === "team" && row.bound_team_id && teamId && row.bound_team_id !== teamId) ||
      (row.scope !== "team" && row.bound_device_fingerprint && deviceFp && row.bound_device_fingerprint !== deviceFp);

    const nextOpenCount = recordOpen ? (row.open_count || 0) + 1 : row.open_count || 0;
    await serviceClient
      .from("license_keys")
      .update({
        status: effectiveStatus,
        last_seen_at: nowIso,
        open_count: nextOpenCount,
        last_ip: geo.ip ?? row.last_ip,
        last_country: geo.country ?? row.last_country,
        last_region: geo.region ?? row.last_region,
        last_city: geo.city ?? row.last_city,
        last_lat: geo.lat ?? row.last_lat,
        last_lon: geo.lon ?? row.last_lon,
        last_isp: geo.isp ?? row.last_isp,
        last_hostname: hostname ?? row.last_hostname,
        last_os: osInfo ?? row.last_os,
        last_app_version: appVersion ?? row.last_app_version,
        last_user_email: userEmail ?? row.last_user_email,
      })
      .eq("id", row.id);

    if (recordOpen) {
      await logEvent(serviceClient, {
        licenseId: row.id,
        keyCode: row.key_code,
        eventType: bindingMismatch || effectiveStatus !== "active" ? "denied" : "opened",
        deviceFingerprint: deviceFp,
        teamId,
        userEmail,
        hostname,
        osInfo,
        appVersion,
        geo,
        details: bindingMismatch ? "Device/team binding mismatch or reset" : `App opened (${effectiveStatus})`,
      });
    }

    return jsonResponse({
      ok: true,
      registered: true,
      keyCode: row.key_code,
      scope: row.scope,
      status: bindingMismatch ? "device_reset" : effectiveStatus,
      customerLabel: row.customer_label,
      isLifetime: row.is_lifetime,
      expiresAt: row.expires_at,
      revokedReason: row.revoked_reason,
      signedToken: row.signed_token,
    });
  }

  return jsonResponse({ ok: false, error: `Unknown action: ${action}` }, 400);
});
