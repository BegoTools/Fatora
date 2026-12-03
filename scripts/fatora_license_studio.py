#!/usr/bin/env python3
# scripts/fatora_license_studio.py
"""
Fatora ERP — Commercial License Control Studio (GUI + CLI Self-Test)

Full commercial control center for Fatora ERP licenses:
- Create Lifetime or Time-Limited keys for:
  * Auto-bind First Device (FTR-XXXX-XXXX-XXXX)
  * Specific Device Fingerprint (online + offline HMAC)
  * Entire Team (team-wide unlock across all employees/branches)
- Live tracking of IP, Geolocation (Country/Region/City/Lat/Lon/ISP),
  Device Hostname, OS, App Version, User Email, First Activation, Last Open Time,
  Total Open Count, and full Activity Audit Timeline.
- Remote control: Rename customer, Suspend/Reactivate with reason, Revoke,
  Reset Device Binding (transfer license to new PC), Extend/Switch to Lifetime,
  Google Maps location opener, WhatsApp ready message copy, and CSV export.
"""

from __future__ import annotations

import argparse
import base64
import csv
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import queue
import re
import secrets
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser

try:
    import tkinter as tk
    from tkinter import filedialog, messagebox, simpledialog, ttk
    HAS_TK = True
except ImportError:
    HAS_TK = False


LICENSE_SIGNING_SECRET = "fatora_erp_license_signing_v1"
LEGACY_LICENSE_SIGNING_SECRET = "easy_store_license_signing_v1"
LIFETIME_COMPAT_EXPIRY = "2099-12-31T23:59:59.000Z"
SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)

DEFAULT_ADMIN_CONFIG_PATH = Path.home() / ".fatora-keys" / "license-admin.json"
DEFAULT_LOCAL_CACHE_PATH = Path.home() / ".fatora-keys" / "issued_licenses_cache.json"


def generate_short_code() -> str:
    chars = [secrets.choice(SHORT_CODE_ALPHABET) for _ in range(12)]
    return f"FTR-{''.join(chars[0:4])}-{''.join(chars[4:8])}-{''.join(chars[8:12])}"


def sign_license_token(payload: dict[str, object], secret: str = LICENSE_SIGNING_SECRET) -> str:
    payload_str = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    b64 = base64.b64encode(payload_str.encode("utf-8")).decode("ascii")
    sig = hmac.new(secret.encode("utf-8"), payload_str.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def verify_license_token(token: str) -> tuple[bool, dict[str, object] | str]:
    trimmed = token.strip()
    if "." not in trimmed:
        return False, "صيغة المفتاح غير صحيحة (لا يوجد فاصل .)"
    b64, sig = trimmed.rsplit(".", 1)
    try:
        payload_str = base64.b64decode(b64.encode("ascii")).decode("utf-8")
    except Exception as err:  # noqa: BLE001
        return False, f"تعذر فك Base64: {err}"

    sig_lower = sig.lower()
    exp_new = hmac.new(LICENSE_SIGNING_SECRET.encode("utf-8"), payload_str.encode("utf-8"), hashlib.sha256).hexdigest()
    exp_leg = hmac.new(
        LEGACY_LICENSE_SIGNING_SECRET.encode("utf-8"), payload_str.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    if not (hmac.compare_digest(exp_new, sig_lower) or hmac.compare_digest(exp_leg, sig_lower)):
        return False, "التوقيع الرقمي غير صالح — مفتاح مزيف أو معدل"

    try:
        payload = json.loads(payload_str)
    except Exception as err:  # noqa: BLE001
        return False, f"بيانات JSON تالفة: {err}"

    if not isinstance(payload, dict) or payload.get("type") != "license":
        return False, "نوع المفتاح غير مدعوم"

    return True, payload


def build_offline_license_payload(
    *,
    scope: str,
    target_id: str,
    customer_name: str,
    is_lifetime: bool,
    expires_at: str | None,
    key_id: str | None = None,
) -> dict[str, object]:
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    payload: dict[str, object] = {
        "type": "license",
        "scope": scope,
        "customerName": customer_name.strip(),
        "issuedAt": now_iso,
        "lifetime": is_lifetime,
        "expiryAt": LIFETIME_COMPAT_EXPIRY if is_lifetime else (expires_at or LIFETIME_COMPAT_EXPIRY),
    }
    if key_id:
        payload["keyId"] = key_id
    if scope == "team":
        payload["teamId"] = target_id.strip()
    else:
        payload["device"] = target_id.strip()
    return payload


def load_admin_config(path: Path = DEFAULT_ADMIN_CONFIG_PATH) -> dict[str, str] | None:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("supabase_url") and data.get("anon_key") and data.get("admin_token"):
            return {
                "supabase_url": str(data["supabase_url"]).rstrip("/"),
                "anon_key": str(data["anon_key"]),
                "admin_token": str(data["admin_token"]),
            }
    except Exception:  # noqa: BLE001
        return None
    return None


def call_license_api(config: dict[str, str], payload: dict[str, object], timeout: int = 20) -> dict[str, object]:
    url = f"{config['supabase_url']}/functions/v1/license-manager"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "apikey": config["anon_key"],
            "x-fatora-admin-token": config["admin_token"],
            "User-Agent": "Fatora-License-Studio/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
            return parsed
        except Exception:  # noqa: BLE001
            return {"ok": False, "error": f"HTTP {err.code}: {raw}"}
    except Exception as err:  # noqa: BLE001
        return {"ok": False, "error": str(err)}


def format_dt_short(iso: str | None) -> str:
    if not iso:
        return "—"
    return str(iso).replace("T", " ")[:19]


def format_location(row: dict[str, object]) -> str:
    city = str(row.get("last_city") or row.get("city") or "").strip()
    region = str(row.get("last_region") or row.get("region") or "").strip()
    country = str(row.get("last_country") or row.get("country") or "").strip()
    parts = [p for p in (city, region, country) if p]
    ip = str(row.get("last_ip") or row.get("ip_address") or "").strip()
    loc = "، ".join(parts)
    if loc and ip:
        return f"{loc} ({ip})"
    return loc or ip or "غير مسجل بعد"


def scope_ar(scope: str | None) -> str:
    if scope == "team":
        return "👥 فريق كامل"
    if scope == "device":
        return "💻 جهاز محدد"
    return "🔓 أول جهاز"


def status_ar(status: str | None) -> str:
    mapping = {
        "issued": "🟡 جاهز للتفعيل",
        "active": "🟢 مفعّل",
        "suspended": "🟠 موقوف مؤقتاً",
        "revoked": "🔴 ملغي نهائياً",
        "expired": "⚫ منتهي",
    }
    return mapping.get(str(status or ""), str(status or ""))


def event_ar(ev: str | None) -> str:
    mapping = {
        "issued": "🔑 إصدار مفتاح",
        "activated": "✅ تفعيل",
        "opened": "🖥 فتح التطبيق",
        "denied": "⛔ محاولة مرفوضة",
        "suspended": "⏸ إيقاف مؤقت",
        "reactivated": "▶ إعادة تفعيل",
        "revoked": "🚫 إلغاء نهائي",
        "device_reset": "🔄 فك ربط الجهاز",
        "renamed": "✏ تعديل اسم/بيانات",
        "extended": "⏳ تعديل الصلاحية",
    }
    return mapping.get(str(ev or ""), str(ev or ""))


def format_customer_whatsapp_msg(row: dict[str, object]) -> str:
    label = str(row.get("customer_label") or "العميل")
    code = str(row.get("key_code") or "")
    token = str(row.get("signed_token") or "")
    scope = str(row.get("scope") or "unbound")
    is_life = bool(row.get("is_lifetime", True))
    validity = "مدى الحياة" if is_life else f"حتى {str(row.get('expires_at') or '')[:10]}"
    scope_txt = "تفعيل الفريق بالكامل (جميع أجهزة الموظفين)" if scope == "team" else "تفعيل الجهاز"

    lines = [
        f"مرحباً {label}،",
        f"بيانات تفعيل نظام Fatora ERP ({scope_txt} — الصلاحية: {validity}):",
        "",
        f"كود التفعيل السريع: {code}",
    ]
    if token:
        lines.extend(["", f"أو مفتاح التفعيل الأوفلاين:", token])
    lines.extend([
        "",
        "طريقة التفعيل:",
        "افتح التطبيق ← الإعدادات ← التراخيص والتفعيل ← الصق الكود واضغط تفعيل الترخيص.",
    ])
    return "\n".join(lines)


def run_self_test(live_check: bool = False) -> int:
    code = generate_short_code()
    assert re.match(r"^FTR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$", code), f"Bad code: {code}"

    payload = build_offline_license_payload(
        scope="device",
        target_id="abcd1234",
        customer_name="صيدلية النور — اختبار عربي",
        is_lifetime=True,
        expires_at=None,
        key_id=code,
    )
    token = sign_license_token(payload)
    ok, decoded = verify_license_token(token)
    assert ok and isinstance(decoded, dict), f"Verify failed: {decoded}"
    assert decoded["customerName"] == "صيدلية النور — اختبار عربي"
    assert decoded["lifetime"] is True
    assert decoded["keyId"] == code

    team_payload = build_offline_license_payload(
        scope="team",
        target_id="11111111-1111-4111-8111-111111111111",
        customer_name="شركة الأفق",
        is_lifetime=True,
        expires_at=None,
        key_id="FTR-TEAM-1234-ABCD",
    )
    team_tok = sign_license_token(team_payload)
    ok2, dec2 = verify_license_token(team_tok)
    assert ok2 and isinstance(dec2, dict) and dec2["scope"] == "team" and dec2["teamId"] == "11111111-1111-4111-8111-111111111111"

    bad_tok = token[:-4] + "0000"
    ok_bad, _ = verify_license_token(bad_tok)
    assert not ok_bad

    if live_check:
        cfg = load_admin_config()
        assert cfg is not None, f"Missing admin config at {DEFAULT_ADMIN_CONFIG_PATH}"
        health = call_license_api(cfg, {"action": "admin_health"})
        assert health.get("ok") is True, f"admin_health failed: {health}"

    print("SELF-TEST PASSED")
    return 0


class LicenseStudioApp:
    def __init__(self, root: "tk.Tk") -> None:
        self.root = root
        self.config = load_admin_config()
        self.queue: queue.Queue[tuple[str, object]] = queue.Queue()
        self.licenses: list[dict[str, object]] = []
        self.events: list[dict[str, object]] = []
        self.teams: list[dict[str, object]] = []
        self.team_label_to_id: dict[str, str] = {}
        self.last_created_row: dict[str, object] | None = None

        self.root.title("Fatora ERP — مركز التحكم وإصدار التراخيص (License Control Studio)")
        self.root.geometry("1220x820")
        self.root.minsize(1020, 700)
        self.root.configure(bg="#0F172A")

        self._setup_styles()
        self._build_ui()
        self._poll_queue()
        self.refresh_all_async()

    def _setup_styles(self) -> None:
        style = ttk.Style()
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure("TNotebook", background="#0F172A", borderwidth=0)
        style.configure("TNotebook.Tab", background="#1E293B", foreground="#CBD5E1", padding=[14, 7], font=("Segoe UI", 10, "bold"))
        style.map("TNotebook.Tab", background=[("selected", "#1D4ED8")], foreground=[("selected", "#FFFFFF")])
        style.configure("Dark.TRadiobutton", background="#1E293B", foreground="#F1F5F9", font=("Segoe UI", 9, "bold"))
        style.configure("Treeview", background="#0F172A", foreground="#E2E8F0", fieldbackground="#0F172A", rowheight=28, font=("Segoe UI", 9))
        style.configure("Treeview.Heading", background="#1E293B", foreground="#93C5FD", font=("Segoe UI", 9, "bold"))
        style.map("Treeview", background=[("selected", "#1D4ED8")], foreground=[("selected", "#FFFFFF")])

    def _build_ui(self) -> None:
        # Header
        hdr = tk.Frame(self.root, bg="#0B2447", padx=18, pady=12)
        hdr.pack(fill="x")

        right_hdr = tk.Frame(hdr, bg="#0B2447")
        right_hdr.pack(side="right")
        tk.Label(
            right_hdr,
            text="🔐 مركز التحكم في التراخيص — Fatora ERP",
            bg="#0B2447",
            fg="#FFFFFF",
            font=("Segoe UI", 15, "bold"),
        ).pack(anchor="e")
        tk.Label(
            right_hdr,
            text="إصدار مفاتيح مدى الحياة • تفعيل الفرق بالكامل • تتبع الموقع الجغرافي ووقت الفتح • إيقاف/نقل عن بُعد",
            bg="#0B2447",
            fg="#93C5FD",
            font=("Segoe UI", 9),
        ).pack(anchor="e")

        left_hdr = tk.Frame(hdr, bg="#0B2447")
        left_hdr.pack(side="left")
        self.conn_badge = tk.Label(
            left_hdr,
            text="جاري الاتصال بالسحابة..." if self.config else "وضع الأوفلاين فقط",
            bg="#065F46" if self.config else "#92400E",
            fg="#FFFFFF",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=5,
        )
        self.conn_badge.pack(side="left", padx=(0, 8))

        tk.Button(
            left_hdr,
            text="🔄 تحديث البيانات الآن",
            command=self.refresh_all_async,
            bg="#1D4ED8",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 9, "bold"),
            padx=12,
            pady=5,
            cursor="hand2",
        ).pack(side="left")

        # Notebook Tabs
        self.notebook = ttk.Notebook(self.root)
        self.notebook.pack(fill="both", expand=True, padx=12, pady=10)

        self.tab_dashboard = tk.Frame(self.notebook, bg="#0F172A")
        self.tab_create = tk.Frame(self.notebook, bg="#0F172A")
        self.tab_events = tk.Frame(self.notebook, bg="#0F172A")
        self.tab_verify = tk.Frame(self.notebook, bg="#0F172A")

        self.notebook.add(self.tab_dashboard, text="  📊 لوحة العملاء والمفاتيح  ")
        self.notebook.add(self.tab_create, text="  🔑 إنشاء مفتاح جديد  ")
        self.notebook.add(self.tab_events, text="  📜 سجل الفتح والمواقع والنشاط  ")
        self.notebook.add(self.tab_verify, text="  🔍 فحص مفتاح  ")

        self._build_dashboard_tab()
        self._build_create_tab()
        self._build_events_tab()
        self._build_verify_tab()

        # Footer status bar
        self.status_bar = tk.Label(
            self.root, text="جاهز.", bg="#020617", fg="#94A3B8", font=("Segoe UI", 9), anchor="e", padx=14, pady=5
        )
        self.status_bar.pack(fill="x")

    # ── TAB 1: Dashboard & Full Remote Control ────────────────────────────
    def _build_dashboard_tab(self) -> None:
        # KPI Cards
        kpi_row = tk.Frame(self.tab_dashboard, bg="#0F172A", pady=8)
        kpi_row.pack(fill="x")
        self.kpi_labels: dict[str, tk.Label] = {}
        cards = [
            ("total", "إجمالي المفاتيح", "#1E293B", "#38BDF8"),
            ("active", "المفعّلة الآن", "#064E3B", "#34D399"),
            ("teams", "مفاتيح الفرق", "#312E81", "#A5B4FC"),
            ("blocked", "موقوف / ملغي", "#7F1D1D", "#FCA5A5"),
            ("opens", "مرات الفتح المسجلة", "#1E293B", "#FBBF24"),
        ]
        for key, title, bg, fg in cards:
            card = tk.Frame(kpi_row, bg=bg, padx=14, pady=8, highlightbackground="#334155", highlightthickness=1)
            card.pack(side="right", fill="x", expand=True, padx=4)
            tk.Label(card, text=title, bg=bg, fg="#CBD5E1", font=("Segoe UI", 8, "bold")).pack(anchor="e")
            val_lbl = tk.Label(card, text="0", bg=bg, fg=fg, font=("Segoe UI", 16, "bold"))
            val_lbl.pack(anchor="e")
            self.kpi_labels[key] = val_lbl

        # Filter bar
        flt = tk.Frame(self.tab_dashboard, bg="#1E293B", padx=10, pady=8)
        flt.pack(fill="x", pady=(0, 8))

        self.search_var = tk.StringVar()
        self.search_var.trace_add("write", lambda *_: self._render_licenses_table())
        self.filter_status_var = tk.StringVar(value="الكل")
        self.filter_scope_var = tk.StringVar(value="الكل")

        tk.Label(flt, text="بحث:", bg="#1E293B", fg="#E2E8F0", font=("Segoe UI", 9, "bold")).pack(side="right", padx=(4, 4))
        tk.Entry(
            flt,
            textvariable=self.search_var,
            width=28,
            bg="#0F172A",
            fg="#FFFFFF",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 9),
            justify="right",
        ).pack(side="right", padx=(10, 4), ipady=3)

        tk.Label(flt, text="الحالة:", bg="#1E293B", fg="#E2E8F0", font=("Segoe UI", 9)).pack(side="right", padx=(8, 4))
        cb_st = ttk.Combobox(
            flt,
            textvariable=self.filter_status_var,
            values=("الكل", "active", "issued", "suspended", "revoked", "expired"),
            state="readonly",
            width=12,
        )
        cb_st.pack(side="right", padx=4)
        cb_st.bind("<<ComboboxSelected>>", lambda _e: self._render_licenses_table())

        tk.Label(flt, text="النطاق:", bg="#1E293B", fg="#E2E8F0", font=("Segoe UI", 9)).pack(side="right", padx=(8, 4))
        cb_sc = ttk.Combobox(
            flt,
            textvariable=self.filter_scope_var,
            values=("الكل", "unbound", "device", "team"),
            state="readonly",
            width=11,
        )
        cb_sc.pack(side="right", padx=4)
        cb_sc.bind("<<ComboboxSelected>>", lambda _e: self._render_licenses_table())

        tk.Button(
            flt,
            text="📤 تصدير CSV",
            command=self._export_csv,
            bg="#334155",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=4,
            cursor="hand2",
        ).pack(side="left")

        # Treeview Table
        tree_wrap = tk.Frame(self.tab_dashboard, bg="#0F172A")
        tree_wrap.pack(fill="both", expand=True)

        cols = ("code", "customer", "scope", "status", "validity", "location", "opens", "last_seen", "device_info")
        self.lic_tree = ttk.Treeview(tree_wrap, columns=cols, show="headings", selectmode="browse")
        headers = {
            "code": ("الكود", 150),
            "customer": ("اسم العميل", 160),
            "scope": ("النطاق", 95),
            "status": ("الحالة", 115),
            "validity": ("الصلاحية", 95),
            "location": ("المكان / اللوكيشن (IP)", 210),
            "opens": ("الفتح", 55),
            "last_seen": ("آخر فتح", 135),
            "device_info": ("الجهاز / البريد / الإصدار", 185),
        }
        for c, (text, w) in headers.items():
            self.lic_tree.heading(c, text=text)
            self.lic_tree.column(c, width=w, anchor="center" if c in ("opens", "scope", "validity") else "w")

        vsb = ttk.Scrollbar(tree_wrap, orient="vertical", command=self.lic_tree.yview)
        self.lic_tree.configure(yscrollcommand=vsb.set)
        self.lic_tree.pack(side="right", fill="both", expand=True)
        vsb.pack(side="left", fill="y")
        self.lic_tree.bind("<<TreeviewSelect>>", lambda _e: self._update_selected_preview())

        # Selected Details & Action Toolbar
        action_box = tk.Frame(self.tab_dashboard, bg="#1E293B", padx=12, pady=10, highlightbackground="#334155", highlightthickness=1)
        action_box.pack(fill="x", pady=(8, 0))

        self.selected_detail_lbl = tk.Label(
            action_box,
            text="اختر مفتاحًا من الجدول لعرض تفاصيله والتحكم فيه عن بُعد.",
            bg="#1E293B",
            fg="#93C5FD",
            font=("Segoe UI", 9, "bold"),
            anchor="e",
            justify="right",
        )
        self.selected_detail_lbl.pack(fill="x", pady=(0, 8))

        btns1 = tk.Frame(action_box, bg="#1E293B")
        btns1.pack(fill="x", pady=(0, 5))
        actions_row1 = [
            ("✏️ تسمية / تعديل البيانات", "#1D4ED8", self._act_rename),
            ("📋 نسخ الكود المختصر", "#334155", lambda: self._act_copy("code")),
            ("🔐 نسخ مفتاح الأوفلاين", "#334155", lambda: self._act_copy("token")),
            ("💬 نسخ رسالة واتساب للعميل", "#059669", lambda: self._act_copy("whatsapp")),
            ("📍 فتح اللوكيشن على الخريطة", "#0284C7", self._act_open_map),
            ("📜 سجل فتح ونشاط العميل", "#475569", self._act_view_events),
        ]
        for txt, col, fn in actions_row1:
            tk.Button(
                btns1, text=txt, command=fn, bg=col, fg="#FFFFFF", relief="flat", font=("Segoe UI", 8, "bold"), padx=9, pady=5, cursor="hand2"
            ).pack(side="right", padx=3)

        btns2 = tk.Frame(action_box, bg="#1E293B")
        btns2.pack(fill="x")
        actions_row2 = [
            ("⏸ إيقاف مؤقت عن بُعد", "#D97706", lambda: self._act_set_status("suspended")),
            ("▶ إعادة تفعيل", "#16A34A", lambda: self._act_set_status("active")),
            ("⛔ إلغاء نهائي", "#B91C1C", lambda: self._act_set_status("revoked")),
            ("🔄 فك ربط الجهاز (نقل لجهاز جديد)", "#7C3AED", self._act_reset_binding),
            ("♾ تحويل لمدى الحياة / تمديد", "#0F766E", self._act_extend),
            ("🗑 حذف المفتاح", "#64748B", self._act_delete),
        ]
        for txt, col, fn in actions_row2:
            tk.Button(
                btns2, text=txt, command=fn, bg=col, fg="#FFFFFF", relief="flat", font=("Segoe UI", 8, "bold"), padx=9, pady=5, cursor="hand2"
            ).pack(side="right", padx=3)

    # ── TAB 2: Create License Key ─────────────────────────────────────────
    def _build_create_tab(self) -> None:
        wrap = tk.Frame(self.tab_create, bg="#0F172A", padx=18, pady=12)
        wrap.pack(fill="both", expand=True)

        form = tk.Frame(wrap, bg="#1E293B", padx=18, pady=14, highlightbackground="#334155", highlightthickness=1)
        form.pack(fill="x")

        self.new_scope_var = tk.StringVar(value="unbound")
        self.new_customer_var = tk.StringVar(value="")
        self.new_phone_var = tk.StringVar(value="")
        self.new_notes_var = tk.StringVar(value="")
        self.new_target_var = tk.StringVar(value="")
        self.new_duration_var = tk.StringVar(value="lifetime")
        self.new_custom_date_var = tk.StringVar(value=(datetime.now(timezone.utc) + timedelta(days=365)).strftime("%Y-%m-%d"))
        self.new_team_combo_var = tk.StringVar(value="")

        # Scope
        s_row = tk.Frame(form, bg="#1E293B")
        s_row.pack(fill="x", pady=(0, 10))
        tk.Label(s_row, text="نوع الترخيص (النطاق):", bg="#1E293B", fg="#F8FAFC", font=("Segoe UI", 10, "bold")).pack(
            side="right", padx=(0, 8)
        )
        for val, txt in (
            ("team", "👥 الفريق بالكامل (كل أجهزة الفريق)"),
            ("device", "💻 جهاز محدد ببصمة (يعمل أوفلاين وأونلاين)"),
            ("unbound", "🔓 كود تلقائي (يرتبط بأول جهاز يفعّله العميل)"),
        ):
            ttk.Radiobutton(
                s_row, text=txt, value=val, variable=self.new_scope_var, style="Dark.TRadiobutton", command=self._on_scope_change
            ).pack(side="right", padx=8)

        # Customer info
        c_grid = tk.Frame(form, bg="#1E293B")
        c_grid.pack(fill="x", pady=(0, 10))
        c_grid.columnconfigure(0, weight=1)
        c_grid.columnconfigure(1, weight=1)

        self._make_labeled_entry(c_grid, 0, 1, "اسم العميل / النشاط التجاري (يظهر لديك وفي الترخيص):", self.new_customer_var)
        self._make_labeled_entry(c_grid, 0, 0, "رقم الهاتف / واتساب (اختياري):", self.new_phone_var)
        self._make_labeled_entry(c_grid, 1, 0, "ملاحظات إدارية (اختياري):", self.new_notes_var, colspan=2)

        # Target Device / Team row
        self.target_frame = tk.Frame(form, bg="#1E293B")
        self.target_frame.pack(fill="x", pady=(0, 10))

        self.target_lbl = tk.Label(
            self.target_frame, text="بصمة الجهاز / معرّف الفريق:", bg="#1E293B", fg="#93C5FD", font=("Segoe UI", 9, "bold")
        )
        self.target_lbl.pack(anchor="e")

        target_input_row = tk.Frame(self.target_frame, bg="#1E293B")
        target_input_row.pack(fill="x", pady=(3, 0))
        self.target_entry = tk.Entry(
            target_input_row,
            textvariable=self.new_target_var,
            bg="#0F172A",
            fg="#38BDF8",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Consolas", 10),
        )
        self.target_entry.pack(side="right", fill="x", expand=True, ipady=5)

        tk.Button(
            target_input_row,
            text="📋 لصق من الحافظة",
            command=self._paste_target_clipboard,
            bg="#334155",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=5,
            cursor="hand2",
        ).pack(side="left", padx=(6, 0))

        self.team_picker_row = tk.Frame(self.target_frame, bg="#1E293B")
        tk.Label(
            self.team_picker_row, text="أو اختر من الفرق المسجلة في السحابة:", bg="#1E293B", fg="#CBD5E1", font=("Segoe UI", 8)
        ).pack(side="right", padx=(6, 0))
        self.team_combo = ttk.Combobox(self.team_picker_row, textvariable=self.new_team_combo_var, state="readonly", width=46)
        self.team_combo.pack(side="right", padx=6)
        self.team_combo.bind("<<ComboboxSelected>>", self._on_team_picked)
        tk.Button(
            self.team_picker_row,
            text="🔄 جلب الفرق",
            command=self.refresh_teams_async,
            bg="#1D4ED8",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=8,
            pady=3,
            cursor="hand2",
        ).pack(side="right")

        # Duration row
        d_row = tk.Frame(form, bg="#1E293B")
        d_row.pack(fill="x", pady=(4, 12))
        tk.Label(d_row, text="مدة الصلاحية:", bg="#1E293B", fg="#F8FAFC", font=("Segoe UI", 10, "bold")).pack(
            side="right", padx=(0, 8)
        )
        for val, txt in (
            ("custom", "تاريخ محدد"),
            ("30", "شهر (30 يوم)"),
            ("180", "6 شهور"),
            ("365", "سنة كاملة"),
            ("lifetime", "♾ مدى الحياة (Lifetime)"),
        ):
            ttk.Radiobutton(d_row, text=txt, value=val, variable=self.new_duration_var, style="Dark.TRadiobutton").pack(
                side="right", padx=6
            )
        tk.Entry(
            d_row,
            textvariable=self.new_custom_date_var,
            width=12,
            bg="#0F172A",
            fg="#F8FAFC",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Consolas", 9),
            justify="center",
        ).pack(side="left")

        tk.Button(
            form,
            text="🔑 إنشاء وتسجيل المفتاح الآن",
            command=self.create_license_async,
            bg="#059669",
            fg="#FFFFFF",
            activebackground="#047857",
            relief="flat",
            font=("Segoe UI", 12, "bold"),
            padx=22,
            pady=10,
            cursor="hand2",
        ).pack(anchor="e")

        # Output Box
        out_card = tk.Frame(wrap, bg="#1E293B", padx=16, pady=12, highlightbackground="#334155", highlightthickness=1)
        out_card.pack(fill="both", expand=True, pady=(10, 0))

        out_hdr = tk.Frame(out_card, bg="#1E293B")
        out_hdr.pack(fill="x", pady=(0, 6))
        tk.Label(out_hdr, text="🎉 المفتاح الصادر الجاهز للإرسال للعميل:", bg="#1E293B", fg="#34D399", font=("Segoe UI", 10, "bold")).pack(
            side="right"
        )
        tk.Button(
            out_hdr,
            text="💬 نسخ رسالة كاملة للعميل",
            command=lambda: self._copy_created("whatsapp"),
            bg="#059669",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=4,
            cursor="hand2",
        ).pack(side="left", padx=(6, 0))
        tk.Button(
            out_hdr,
            text="🔐 نسخ المفتاح الكامل (أوفلاين)",
            command=lambda: self._copy_created("token"),
            bg="#1D4ED8",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=4,
            cursor="hand2",
        ).pack(side="left", padx=(6, 0))
        tk.Button(
            out_hdr,
            text="📋 نسخ الكود المختصر",
            command=lambda: self._copy_created("code"),
            bg="#334155",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=4,
            cursor="hand2",
        ).pack(side="left")

        self.created_output = tk.Text(
            out_card, height=9, bg="#020617", fg="#E2E8F0", font=("Consolas", 10), relief="flat", wrap="word"
        )
        self.created_output.pack(fill="both", expand=True)

        self._on_scope_change()

    def _make_labeled_entry(self, parent: tk.Frame, row: int, col: int, label: str, var: tk.StringVar, colspan: int = 1) -> None:
        cell = tk.Frame(parent, bg="#1E293B")
        cell.grid(row=row, column=col, columnspan=colspan, sticky="ew", padx=6, pady=4)
        tk.Label(cell, text=label, bg="#1E293B", fg="#CBD5E1", font=("Segoe UI", 8, "bold"), anchor="e").pack(fill="x")
        tk.Entry(
            cell,
            textvariable=var,
            bg="#0F172A",
            fg="#FFFFFF",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 10),
            justify="right",
        ).pack(fill="x", ipady=5)

    # ── TAB 3: Live Events & Geo Timeline ─────────────────────────────────
    def _build_events_tab(self) -> None:
        top = tk.Frame(self.tab_events, bg="#1E293B", padx=10, pady=8)
        top.pack(fill="x", pady=(6, 8))

        self.ev_filter_var = tk.StringVar()
        self.ev_filter_var.trace_add("write", lambda *_: self._render_events_table())

        tk.Label(top, text="تصفية حسب الكود أو العميل أو المدينة:", bg="#1E293B", fg="#F8FAFC", font=("Segoe UI", 9, "bold")).pack(
            side="right", padx=6
        )
        tk.Entry(
            top,
            textvariable=self.ev_filter_var,
            width=32,
            bg="#0F172A",
            fg="#FFFFFF",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 9),
            justify="right",
        ).pack(side="right", padx=6, ipady=3)

        tk.Button(
            top,
            text="📍 فتح لوكيشن الحدث المحدد",
            command=self._open_selected_event_map,
            bg="#0284C7",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=4,
            cursor="hand2",
        ).pack(side="left", padx=(6, 0))

        tk.Button(
            top,
            text="مسح التصفية",
            command=lambda: self.ev_filter_var.set(""),
            bg="#334155",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=4,
            cursor="hand2",
        ).pack(side="left")

        wrap = tk.Frame(self.tab_events, bg="#0F172A")
        wrap.pack(fill="both", expand=True)

        cols = ("time", "key", "event", "location", "isp", "device", "email", "details")
        self.ev_tree = ttk.Treeview(wrap, columns=cols, show="headings", selectmode="browse")
        for c, txt, w in (
            ("time", "الوقت (UTC)", 135),
            ("key", "الكود", 145),
            ("event", "الحدث", 130),
            ("location", "المكان / اللوكيشن (IP)", 200),
            ("isp", "شركة الإنترنت", 130),
            ("device", "الجهاز / النظام / الإصدار", 170),
            ("email", "البريد", 150),
            ("details", "التفاصيل", 190),
        ):
            self.ev_tree.heading(c, text=txt)
            self.ev_tree.column(c, width=w, anchor="w")

        vsb = ttk.Scrollbar(wrap, orient="vertical", command=self.ev_tree.yview)
        self.ev_tree.configure(yscrollcommand=vsb.set)
        self.ev_tree.pack(side="right", fill="both", expand=True)
        vsb.pack(side="left", fill="y")

    # ── TAB 4: Verify Key ─────────────────────────────────────────────────
    def _build_verify_tab(self) -> None:
        wrap = tk.Frame(self.tab_verify, bg="#1E293B", padx=18, pady=16)
        wrap.pack(fill="both", expand=True, padx=14, pady=14)

        tk.Label(
            wrap, text="الصق مفتاح التفعيل (eyJ... أو FTR-XXXX-XXXX-XXXX) لفحصه:", bg="#1E293B", fg="#F8FAFC", font=("Segoe UI", 10, "bold")
        ).pack(anchor="e")

        self.verify_input = tk.Text(wrap, height=4, bg="#0F172A", fg="#38BDF8", insertbackground="#FFFFFF", font=("Consolas", 10), relief="flat")
        self.verify_input.pack(fill="x", pady=8)

        tk.Button(
            wrap,
            text="🔍 فحص وتحليل المفتاح",
            command=self._run_verify_key,
            bg="#1D4ED8",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 10, "bold"),
            padx=16,
            pady=7,
            cursor="hand2",
        ).pack(anchor="e", pady=(0, 8))

        self.verify_result = tk.Text(wrap, height=12, bg="#020617", fg="#E2E8F0", font=("Consolas", 10), relief="flat")
        self.verify_result.pack(fill="both", expand=True)

    # ── Helpers & Async API Workers ───────────────────────────────────────
    def _on_scope_change(self) -> None:
        sc = self.new_scope_var.get()
        if sc == "unbound":
            self.target_frame.pack_forget()
        elif sc == "device":
            self.target_frame.pack(fill="x", pady=(0, 10))
            self.team_picker_row.pack_forget()
            self.target_lbl.configure(text="بصمة جهاز العميل (Device Fingerprint — ينسخها العميل من الإعدادات):")
        else:
            self.target_frame.pack(fill="x", pady=(0, 10))
            self.team_lbl.configure() if hasattr(self, "team_lbl") else None
            self.target_lbl.configure(text="معرّف الفريق Team ID (اتركه فارغاً ليرتبط بأول فريق يفعّله، أو اختر الفريق من القائمة):")
            self.team_picker_row.pack(fill="x", pady=(6, 0))
            if not self.teams and self.config:
                self.refresh_teams_async()

    def _paste_target_clipboard(self) -> None:
        try:
            txt = self.root.clipboard_get().strip()
            if txt:
                self.new_target_var.set(txt)
        except tk.TclError:
            pass

    def _on_team_picked(self, _e: object = None) -> None:
        picked = self.new_team_combo_var.get()
        tid = self.team_label_to_id.get(picked)
        if tid:
            self.new_target_var.set(tid)

    def _poll_queue(self) -> None:
        while not self.queue.empty():
            kind, data = self.queue.get_nowait()
            if kind == "status":
                self.status_bar.configure(text=str(data))
            elif kind == "data":
                assert isinstance(data, dict)
                self.licenses = list(data.get("licenses") or [])
                self.events = list(data.get("events") or [])
                self._render_licenses_table()
                self._render_events_table()
                self.conn_badge.configure(text="🟢 متصل بمركز التحكم (Supabase)", bg="#065F46")
                self.status_bar.configure(text=f"تم التحديث بنجاح ({datetime.now().strftime('%H:%M:%S')}) — {len(self.licenses)} مفتاح.")
            elif kind == "teams":
                assert isinstance(data, list)
                self.teams = data
                self.team_label_to_id = {}
                labels: list[str] = []
                for t in data:
                    lbl = f"{t.get('name', 'Team')} | {t.get('ownerEmail') or t.get('id')} ({t.get('memberCount', 1)} أعضاء)"
                    self.team_label_to_id[lbl] = str(t.get("id", ""))
                    labels.append(lbl)
                self.team_combo["values"] = labels
            elif kind == "created":
                assert isinstance(data, dict)
                self.last_created_row = data
                self._display_created_row(data)
                self.refresh_all_async()
                messagebox.showinfo("تم إنشاء المفتاح", f"تم إصدار المفتاح بنجاح:\n{data.get('key_code')}")
            elif kind == "error":
                self.status_bar.configure(text=f"⚠ خطأ: {data}")
                messagebox.showerror("خطأ", str(data))
            elif kind == "info_refresh":
                self.status_bar.configure(text=str(data))
                self.refresh_all_async()
        self.root.after(120, self._poll_queue)

    def refresh_all_async(self) -> None:
        if not self.config:
            self.status_bar.configure(text="تنبيه: ملف إعدادات السحابة غير موجود — يعمل في الوضع المحلي فقط.")
            return
        self.status_bar.configure(text="جاري تحميل قائمة العملاء وسجل الفتح والمواقع...")

        def worker() -> None:
            r_lic = call_license_api(self.config, {"action": "admin_list_licenses"})
            if not r_lic.get("ok"):
                self.queue.put(("error", r_lic.get("error", "تعذر تحميل المفاتيح")))
                return
            r_ev = call_license_api(self.config, {"action": "admin_list_events", "limit": 250})
            self.queue.put(
                (
                    "data",
                    {
                        "licenses": r_lic.get("licenses", []),
                        "events": r_ev.get("events", []) if r_ev.get("ok") else [],
                    },
                )
            )

        threading.Thread(target=worker, daemon=True).start()

    def refresh_teams_async(self) -> None:
        if not self.config:
            return

        def worker() -> None:
            res = call_license_api(self.config, {"action": "admin_list_teams"})
            if res.get("ok"):
                self.queue.put(("teams", res.get("teams", [])))

        threading.Thread(target=worker, daemon=True).start()

    def _render_licenses_table(self) -> None:
        total = len(self.licenses)
        active = sum(1 for r in self.licenses if r.get("status") == "active")
        teams = sum(1 for r in self.licenses if r.get("scope") == "team")
        blocked = sum(1 for r in self.licenses if r.get("status") in ("suspended", "revoked"))
        opens = sum(int(r.get("open_count") or 0) for r in self.licenses)

        self.kpi_labels["total"].configure(text=str(total))
        self.kpi_labels["active"].configure(text=str(active))
        self.kpi_labels["teams"].configure(text=str(teams))
        self.kpi_labels["blocked"].configure(text=str(blocked))
        self.kpi_labels["opens"].configure(text=str(opens))

        for item in self.lic_tree.get_children():
            self.lic_tree.delete(item)

        q = self.search_var.get().strip().lower()
        st_f = self.filter_status_var.get()
        sc_f = self.filter_scope_var.get()

        for row in self.licenses:
            if st_f != "الكل" and row.get("status") != st_f:
                continue
            if sc_f != "الكل" and row.get("scope") != sc_f:
                continue
            blob = " ".join(
                str(row.get(k) or "")
                for k in ("key_code", "customer_label", "customer_phone", "last_city", "last_country", "last_ip", "last_hostname", "last_user_email")
            ).lower()
            if q and q not in blob:
                continue

            validity = "♾ مدى الحياة" if row.get("is_lifetime") else str(row.get("expires_at") or "")[:10]
            dev_summary = " | ".join(
                p for p in (str(row.get("last_hostname") or ""), str(row.get("last_user_email") or ""), str(row.get("last_app_version") or "")) if p
            ) or "—"
            self.lic_tree.insert(
                "",
                "end",
                iid=str(row.get("id")),
                values=(
                    row.get("key_code", ""),
                    row.get("customer_label", ""),
                    scope_ar(str(row.get("scope") or "")),
                    status_ar(str(row.get("status") or "")),
                    validity,
                    format_location(row),
                    row.get("open_count", 0),
                    format_dt_short(str(row.get("last_seen_at") or "") or None),
                    dev_summary,
                ),
            )

    def _render_events_table(self) -> None:
        for item in self.ev_tree.get_children():
            self.ev_tree.delete(item)
        q = self.ev_filter_var.get().strip().lower()
        for idx, ev in enumerate(self.events):
            blob = " ".join(str(ev.get(k) or "") for k in ("key_code", "event_type", "city", "country", "ip_address", "user_email", "hostname", "details")).lower()
            if q and q not in blob:
                continue
            dev = " / ".join(p for p in (str(ev.get("hostname") or ""), str(ev.get("os_info") or ""), str(ev.get("app_version") or "")) if p) or "—"
            self.ev_tree.insert(
                "",
                "end",
                iid=str(idx),
                values=(
                    format_dt_short(str(ev.get("created_at") or "")),
                    ev.get("key_code", ""),
                    event_ar(str(ev.get("event_type") or "")),
                    format_location(ev),
                    ev.get("isp") or "—",
                    dev,
                    ev.get("user_email") or "—",
                    ev.get("details") or "",
                ),
            )

    def _get_selected_license(self) -> dict[str, object] | None:
        sel = self.lic_tree.selection()
        if not sel:
            messagebox.showwarning("تنبيه", "اختر صف مفتاح من الجدول أولاً.")
            return None
        target_id = sel[0]
        for row in self.licenses:
            if str(row.get("id")) == target_id:
                return row
        return None

    def _update_selected_preview(self) -> None:
        sel = self.lic_tree.selection()
        if not sel:
            return
        row = next((r for r in self.licenses if str(r.get("id")) == sel[0]), None)
        if not row:
            return
        msg = (
            f"العميل: {row.get('customer_label')}  |  الكود: {row.get('key_code')}  |  "
            f"الهاتف: {row.get('customer_phone') or '—'}  |  "
            f"تاريخ التفعيل: {format_dt_short(str(row.get('activated_at') or '') or None)}  |  "
            f"آخر فتح: {format_dt_short(str(row.get('last_seen_at') or '') or None)}  |  "
            f"شركة الإنترنت: {row.get('last_isp') or '—'}"
        )
        if row.get("revoked_reason"):
            msg += f"  |  سبب الإيقاف: {row.get('revoked_reason')}"
        self.selected_detail_lbl.configure(text=msg)

    def create_license_async(self) -> None:
        scope = self.new_scope_var.get()
        customer = self.new_customer_var.get().strip() or "عميل جديد"
        phone = self.new_phone_var.get().strip()
        notes = self.new_notes_var.get().strip()
        target = self.new_target_var.get().strip()
        dur = self.new_duration_var.get()

        if scope == "device" and not target:
            messagebox.showerror("بيانات ناقصة", "يرجى لصق بصمة جهاز العميل أولاً، أو اختيار نوع «كود تلقائي» إذا لم تأخذ البصمة بعد.")
            return
        if scope == "team" and target and not UUID_RE.match(target):
            messagebox.showerror("معرّف غير صالح", "معرّف الفريق Team ID يجب أن يكون UUID صالحًا (أو اتركه فارغًا ليرتبط تلقائيًا بأول فريق يفعّله).")
            return

        is_lifetime = dur == "lifetime"
        expires_at = None
        if not is_lifetime:
            if dur == "custom":
                try:
                    dt = datetime.strptime(self.new_custom_date_var.get().strip(), "%Y-%m-%d").replace(
                        hour=23, minute=59, second=59, tzinfo=timezone.utc
                    )
                    expires_at = dt.strftime("%Y-%m-%dT%H:%M:%SZ")
                except ValueError:
                    messagebox.showerror("تاريخ غير صالح", "يرجى كتابة التاريخ بصيغة YYYY-MM-DD مثل 2027-12-31")
                    return
            else:
                days = int(dur)
                expires_at = (datetime.now(timezone.utc) + timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")

        if not self.config:
            # Offline fallback when no cloud config is available
            if scope == "unbound":
                messagebox.showerror("غير متصل", "الأكواد التلقائية تتطلب الاتصال بالسحابة؛ في وضع الأوفلاين اختر «جهاز محدد» أو «فريق».")
                return
            code = generate_short_code()
            payload = build_offline_license_payload(
                scope=scope, target_id=target, customer_name=customer, is_lifetime=is_lifetime, expires_at=expires_at, key_id=code
            )
            tok = sign_license_token(payload)
            row = {
                "key_code": code,
                "signed_token": tok,
                "scope": scope,
                "customer_label": customer,
                "is_lifetime": is_lifetime,
                "expires_at": expires_at,
            }
            self.last_created_row = row
            self._display_created_row(row)
            return

        req_payload = {
            "action": "admin_create_license",
            "scope": scope,
            "customerLabel": customer,
            "customerPhone": phone or None,
            "notes": notes or None,
            "isLifetime": is_lifetime,
            "expiresAt": expires_at,
            "deviceFingerprint": target if scope == "device" else None,
            "teamId": target if scope == "team" and target else None,
        }
        self.status_bar.configure(text="جاري إنشاء وتسجيل المفتاح على السحابة...")

        def worker() -> None:
            res = call_license_api(self.config, req_payload)
            if not res.get("ok") or not isinstance(res.get("license"), dict):
                self.queue.put(("error", res.get("error", "تعذر إنشاء المفتاح")))
                return
            self.queue.put(("created", res["license"]))

        threading.Thread(target=worker, daemon=True).start()

    def _display_created_row(self, row: dict[str, object]) -> None:
        self.created_output.delete("1.0", "end")
        msg = format_customer_whatsapp_msg(row)
        self.created_output.insert("1.0", msg)

    def _copy_created(self, mode: str) -> None:
        if not self.last_created_row:
            return
        self._copy_row_value(self.last_created_row, mode)

    def _copy_row_value(self, row: dict[str, object], mode: str) -> None:
        if mode == "code":
            val = str(row.get("key_code") or "")
        elif mode == "token":
            val = str(row.get("signed_token") or "")
            if not val:
                messagebox.showinfo(
                    "معلومة",
                    "هذا المفتاح في وضع «أول جهاز» ولم يُفعَّل بعد؛ انسخ الكود المختصر (FTR-...) للعميل، وبعد تفعيله على جهازه سيُولَّد مفتاح الأوفلاين تلقائيًا.",
                )
                return
        else:
            val = format_customer_whatsapp_msg(row)

        self.root.clipboard_clear()
        self.root.clipboard_append(val)
        self.status_bar.configure(text="✔ تم النسخ إلى الحافظة بنجاح.")

    def _act_copy(self, mode: str) -> None:
        row = self._get_selected_license()
        if row:
            self._copy_row_value(row, mode)

    def _act_rename(self) -> None:
        row = self._get_selected_license()
        if not row or not self.config:
            return
        new_name = simpledialog.askstring("تسمية العميل", "أدخل الاسم الجديد للعميل / المتجر:", initialvalue=str(row.get("customer_label") or ""))
        if not new_name or not new_name.strip():
            return
        new_phone = simpledialog.askstring("رقم الهاتف (اختياري)", "رقم الهاتف / واتساب:", initialvalue=str(row.get("customer_phone") or ""))
        new_notes = simpledialog.askstring("ملاحظات (اختياري)", "ملاحظات:", initialvalue=str(row.get("notes") or ""))

        def worker() -> None:
            res = call_license_api(
                self.config,
                {
                    "action": "admin_update_license",
                    "id": row["id"],
                    "customerLabel": new_name.strip(),
                    "customerPhone": (new_phone or "").strip() or None,
                    "notes": (new_notes or "").strip() or None,
                },
            )
            if not res.get("ok"):
                self.queue.put(("error", res.get("error", "فشل التعديل")))
            else:
                self.queue.put(("info_refresh", f"✔ تم تحديث بيانات {new_name.strip()}"))

        threading.Thread(target=worker, daemon=True).start()

    def _act_set_status(self, next_status: str) -> None:
        row = self._get_selected_license()
        if not row or not self.config:
            return
        reason = None
        if next_status in ("suspended", "revoked"):
            title = "سبب الإيقاف المؤقت" if next_status == "suspended" else "سبب الإلغاء النهائي"
            reason = simpledialog.askstring(title, "اكتب السبب الذي سيظهر للعميل (اختياري):", initialvalue="")
            if reason is None:
                return

        def worker() -> None:
            res = call_license_api(
                self.config,
                {"action": "admin_set_status", "id": row["id"], "status": next_status, "reason": reason},
            )
            if not res.get("ok"):
                self.queue.put(("error", res.get("error", "فشل تغيير الحالة")))
            else:
                self.queue.put(("info_refresh", f"✔ تم تحديث حالة {row['key_code']} إلى {next_status}"))

        threading.Thread(target=worker, daemon=True).start()

    def _act_reset_binding(self) -> None:
        row = self._get_selected_license()
        if not row or not self.config:
            return
        if not messagebox.askyesno(
            "تأكيد فك الربط",
            f"هل تريد فك ربط المفتاح {row['key_code']} من الجهاز/الفريق الحالي ليتمكن العميل من تفعيله على جهاز آخر؟",
        ):
            return

        def worker() -> None:
            res = call_license_api(self.config, {"action": "admin_reset_binding", "id": row["id"]})
            if not res.get("ok"):
                self.queue.put(("error", res.get("error", "فشل فك الربط")))
            else:
                self.queue.put(("info_refresh", f"✔ تم فك ربط {row['key_code']} بنجاح"))

        threading.Thread(target=worker, daemon=True).start()

    def _act_extend(self) -> None:
        row = self._get_selected_license()
        if not row or not self.config:
            return
        ans = simpledialog.askstring(
            "تعديل الصلاحية",
            "اكتب 'lifetime' للتحويل إلى مدى الحياة، أو اكتب تاريخ الانتهاء بصيغة YYYY-MM-DD (مثل 2027-12-31):",
            initialvalue="lifetime",
        )
        if not ans or not ans.strip():
            return
        val = ans.strip()
        is_life = val.lower() == "lifetime"
        exp_iso = None
        if not is_life:
            try:
                dt = datetime.strptime(val, "%Y-%m-%d").replace(hour=23, minute=59, second=59, tzinfo=timezone.utc)
                exp_iso = dt.strftime("%Y-%m-%dT%H:%M:%SZ")
            except ValueError:
                messagebox.showerror("صيغة خاطئة", "استخدم 'lifetime' أو YYYY-MM-DD")
                return

        def worker() -> None:
            res = call_license_api(
                self.config,
                {"action": "admin_update_license", "id": row["id"], "isLifetime": is_life, "expiresAt": exp_iso},
            )
            if not res.get("ok"):
                self.queue.put(("error", res.get("error", "فشل تعديل الصلاحية")))
            else:
                self.queue.put(("info_refresh", f"✔ تم تحديث صلاحية {row['key_code']}"))

        threading.Thread(target=worker, daemon=True).start()

    def _act_delete(self) -> None:
        row = self._get_selected_license()
        if not row or not self.config:
            return
        if not messagebox.askyesno("تأكيد الحذف", f"حذف المفتاح {row['key_code']} نهائياً من قاعدة البيانات؟"):
            return

        def worker() -> None:
            res = call_license_api(self.config, {"action": "admin_delete_license", "id": row["id"]})
            if not res.get("ok"):
                self.queue.put(("error", res.get("error", "فشل الحذف")))
            else:
                self.queue.put(("info_refresh", f"✔ تم حذف {row['key_code']}"))

        threading.Thread(target=worker, daemon=True).start()

    def _act_open_map(self) -> None:
        row = self._get_selected_license()
        if not row:
            return
        self._open_coords_or_city(row.get("last_lat"), row.get("last_lon"), row.get("last_city"), row.get("last_country"))

    def _open_selected_event_map(self) -> None:
        sel = self.ev_tree.selection()
        if not sel:
            messagebox.showwarning("تنبيه", "اختر حدثًا من الجدول أولاً.")
            return
        ev = self.events[int(sel[0])]
        self._open_coords_or_city(ev.get("latitude"), ev.get("longitude"), ev.get("city"), ev.get("country"))

    def _open_coords_or_city(self, lat: object, lon: object, city: object, country: object) -> None:
        if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
            webbrowser.open(f"https://www.google.com/maps?q={lat},{lon}")
        elif city or country:
            q = "+".join(str(x) for x in (city, country) if x).replace(" ", "+")
            webbrowser.open(f"https://www.google.com/maps/search/{q}")
        else:
            messagebox.showinfo("الموقع", "لم يتم تسجيل موقع جغرافي لهذا المفتاح بعد (يُسجّل تلقائياً عند التفعيل أو فتح العميل للتطبيق).")

    def _act_view_events(self) -> None:
        row = self._get_selected_license()
        if not row:
            return
        self.ev_filter_var.set(str(row.get("key_code") or ""))
        self.notebook.select(self.tab_events)

    def _export_csv(self) -> None:
        if not self.licenses:
            messagebox.showinfo("تصدير", "لا توجد بيانات للتصدير.")
            return
        out_path = filedialog.asksaveasfilename(
            title="حفظ جدول التراخيص CSV",
            defaultextension=".csv",
            filetypes=[("CSV files", "*.csv")],
            initialfile=f"fatora_licenses_{datetime.now().strftime('%Y-%m-%d')}.csv",
        )
        if not out_path:
            return
        fields = [
            "key_code", "customer_label", "customer_phone", "scope", "status", "is_lifetime",
            "expires_at", "bound_device_fingerprint", "bound_team_id", "open_count",
            "activated_at", "last_seen_at", "last_ip", "last_country", "last_region",
            "last_city", "last_lat", "last_lon", "last_isp", "last_hostname", "last_os", "last_app_version", "last_user_email",
        ]
        with open(out_path, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
            writer.writeheader()
            for r in self.licenses:
                writer.writerow(r)
        self.status_bar.configure(text=f"✔ تم التصدير إلى {out_path}")

    def _run_verify_key(self) -> None:
        raw = self.verify_input.get("1.0", "end").strip()
        self.verify_result.delete("1.0", "end")
        if not raw:
            self.verify_result.insert("1.0", "الصق مفتاح التفعيل أولاً.")
            return
        if re.match(r"^FTR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$", raw, re.IGNORECASE):
            found = next((r for r in self.licenses if str(r.get("key_code", "")).upper() == raw.upper()), None)
            if found:
                self.verify_result.insert("1.0", json.dumps(found, indent=2, ensure_ascii=False))
            else:
                self.verify_result.insert("1.0", "كود سحابي — اضغط تحديث البيانات في التبويب الأول للبحث عنه.")
            return
        ok, payload = verify_license_token(raw)
        if ok:
            self.verify_result.insert("1.0", "✅ توقيع سليم وصالح:\n\n" + json.dumps(payload, indent=2, ensure_ascii=False))
        else:
            self.verify_result.insert("1.0", f"❌ غير صالح: {payload}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Fatora ERP Commercial License Control Studio")
    parser.add_argument("--self-test", action="store_true", help="Run headless tests and exit")
    parser.add_argument("--live-check", action="store_true", help="Verify live Supabase admin_health during --self-test")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test(live_check=args.live_check)

    if not HAS_TK:
        print("Tkinter غير متوفر.", file=sys.stderr)
        return 1

    repo_dir = Path(__file__).resolve().parent.parent
    root = tk.Tk()
    ico = repo_dir / "src-tauri" / "icons" / "icon.ico"
    if ico.exists():
        try:
            root.iconbitmap(default=str(ico))
        except tk.TclError:
            pass
    LicenseStudioApp(root)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
