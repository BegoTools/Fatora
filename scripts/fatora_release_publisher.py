#!/usr/bin/env python3
# scripts/fatora_release_publisher.py
"""
Fatora ERP — One-Click Release Publisher (GUI + CLI Self-Test)

Automates the full Fatora release workflow:
1. Detects current local version, live customer channel version, and uncommitted changes.
2. Auto-generates bilingual release notes from modified paths (editable if desired).
3. Snapshots target version/manifest files before edits and rolls back cleanly on pre-commit failure.
4. Bumps version across package.json, package-lock.json, src-tauri/tauri.conf.json,
   src-tauri/Cargo.toml, src-tauri/Cargo.lock (when cargo is present), src/i18n.ts,
   src/services/updateCatalog.ts, and .github/release-manifest.json.
5. Runs the full local quality gate (check:i18n, lint, typecheck, test, build,
   verify:supabase:security, release:verify, plus cargo check --offline when src-tauri/ changed).
6. Checks staged paths against forbidden secret/backup patterns (*.key, .env, *.bak, fatora-updater*).
7. Commits, creates annotated tag v<X.Y.Z>, pushes main & tag to trigger GitHub Actions
   "Approved Windows Release" (.github/workflows/release.yml), and optionally monitors
   the live public channel URL until the new release reaches customers.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser

try:
    import tkinter as tk
    from tkinter import messagebox, scrolledtext, ttk
    HAS_TK = True
except ImportError:
    HAS_TK = False


RELEASES_OWNER_REPO = "BegoTools/BegoTools-Fatora-Releases"
CODE_OWNER_REPO = "BegoTools/Fatora"
ACTIONS_WORKFLOW_URL = f"https://github.com/{CODE_OWNER_REPO}/actions/workflows/release.yml"
PUBLIC_RELEASES_URL = f"https://github.com/{RELEASES_OWNER_REPO}/releases"
DEFAULT_SUPPORT_URL = "https://t.me/ahmed_mabrouk10"
DEFAULT_SUPPORT_CONTACT = "ahmed.mabrouk.dev@gmail.com | Telegram: @ahmed_mabrouk10"

SEMVER_RE = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)

FORBIDDEN_STAGE_RE = re.compile(
    r"(?:^|/)(?:\.env(?:\.[^/]+)?|fatora-updater[^/]*|[^/]*\.(?:key|bak))$",
    re.IGNORECASE,
)

# Paths mapped to human-readable bilingual highlights for 1-click auto-summarization
PATH_HIGHLIGHTS: list[tuple[str, str, str]] = [
    ("src/pages/Sales.tsx", "تحسينات شاشة المبيعات ونقاط البيع", "Sales & POS screen improvements"),
    ("src/components/pos/", "تطوير تجربة نقطة البيع وحماية الجلسة", "POS workflow and session safeguards"),
    ("src/pages/Purchases.tsx", "تطوير المشتريات وفواتير الموردين", "Purchases & supplier invoice updates"),
    ("src/pages/Reports.tsx", "تحديث التقارير والبيانات المالية", "Financial & operational reports updates"),
    ("src/services/financials.ts", "تحسين المحرك المحاسبي والقوائم المالية", "Accounting engine & financial statement updates"),
    ("src/services/tax", "تحديثات احتساب ضريبة القيمة المضافة", "VAT & tax calculation updates"),
    ("src/pages/Inventory.tsx", "تطوير إدارة المخزون والأصناف", "Inventory & stock management updates"),
    ("src/services/warehouse.ts", "تحسين حركات المستودعات والجرد", "Warehouse & stock count improvements"),
    ("src/pages/Customers.tsx", "تحديثات إدارة العملاء وكشوف الحساب", "Customer management & ledger updates"),
    ("src/pages/Treasury.tsx", "تطوير الخزينة وحركات النقدية", "Treasury & cash control updates"),
    ("src/services/treasury", "تحسين ضوابط الخزينة والسيولة", "Treasury controls & validation updates"),
    ("src/pages/HR.tsx", "تحديثات الموارد البشرية والرواتب", "HR & payroll module updates"),
    ("src/pages/Returns.tsx", "تطوير شاشة المرتجعات", "Sales & purchase returns updates"),
    ("src/pages/Exchange.tsx", "تطوير شاشة الاستبدال", "Exchange invoice module updates"),
    ("src/pages/Expenses.tsx", "تحديث إدارة المصروفات", "Expenses tracking updates"),
    ("src/pages/Settings.tsx", "تحديثات الإعدادات والنظام", "System settings updates"),
    ("src/components/settings/LicenseSettings.tsx", "تحديث إعدادات الترخيص والتفعيل", "License & activation settings updates"),
    ("src/services/license.ts", "تطوير التحقق من الترخيص", "License verification improvements"),
    ("src/services/ai/", "تطوير قدرات المساعد الذكي", "AI Assistant capabilities & safeguards"),
    ("src/components/ai/", "تحسين واجهة المساعد الذكي", "AI Assistant UI improvements"),
    ("src/pages/Support.tsx", "تطوير صفحة الدعم الفني", "Technical Support page improvements"),
    ("src/components/invoice/", "تحديث تصميم وطباعة الفواتير", "Invoice designer & print template updates"),
    ("src/db/", "تحسين قاعدة البيانات والنسخ الاحتياطي", "Database storage & backup improvements"),
    ("supabase/", "تحديثات قاعدة البيانات السحابية والمزامنة", "Supabase schema & edge function updates"),
    ("src-tauri/", "تحديثات غلاف سطح المكتب والمثبت", "Tauri desktop shell & updater improvements"),
    ("src/context/AppContext.tsx", "تحديثات منطق الأعمال الأساسي", "Core ERP state & transaction updates"),
]


@dataclass(frozen=True)
class SemVer:
    major: int
    minor: int
    patch: int
    prerelease: str = ""
    build: str = ""

    @property
    def core(self) -> str:
        return f"{self.major}.{self.minor}.{self.patch}"

    @property
    def raw(self) -> str:
        out = self.core
        if self.prerelease:
            out += f"-{self.prerelease}"
        if self.build:
            out += f"+{self.build}"
        return out


def parse_semver(version: str) -> SemVer:
    clean = str(version or "").strip().lstrip("vV")
    m = SEMVER_RE.match(clean)
    if not m:
        raise ValueError(f"رقم إصدار غير صالح (SemVer): {version!r}")
    return SemVer(
        major=int(m.group(1)),
        minor=int(m.group(2)),
        patch=int(m.group(3)),
        prerelease=m.group(4) or "",
        build=m.group(5) or "",
    )


def bump_semver(version: str, kind: str) -> str:
    sv = parse_semver(version)
    if kind == "major":
        return f"{sv.major + 1}.0.0"
    if kind == "minor":
        return f"{sv.major}.{sv.minor + 1}.0"
    if kind == "patch":
        return f"{sv.major}.{sv.minor}.{sv.patch + 1}"
    raise ValueError(f"Unknown bump kind: {kind}")


def compare_semver(a: str, b: str) -> int:
    sa = parse_semver(a)
    sb = parse_semver(b)
    for x, y in ((sa.major, sb.major), (sa.minor, sb.minor), (sa.patch, sb.patch)):
        if x != y:
            return 1 if x > y else -1
    if not sa.prerelease and sb.prerelease:
        return 1
    if sa.prerelease and not sb.prerelease:
        return -1
    if sa.prerelease == sb.prerelease:
        return 0
    return 1 if sa.prerelease > sb.prerelease else -1


def is_forbidden_path(rel_path: str) -> bool:
    norm = rel_path.replace("\\", "/").strip()
    if not norm:
        return False
    return bool(FORBIDDEN_STAGE_RE.search(norm))


def find_forbidden_paths(paths: list[str]) -> list[str]:
    return [p for p in paths if is_forbidden_path(p)]


def windows_subprocess_kwargs() -> dict[str, object]:
    kwargs: dict[str, object] = {}
    if sys.platform == "win32":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return kwargs


def build_git_cmd(args: list[str], *, remote: bool = False) -> list[str]:
    cmd = ["git"]
    if remote and os.environ.get("GIT_SSL_CAINFO"):
        cmd.extend(["-c", "http.sslBackend=openssl"])
    cmd.extend(args)
    return cmd


def run_cmd(
    cmd: list[str],
    cwd: Path,
    timeout: int = 300,
) -> tuple[int, str]:
    env = os.environ.copy()
    env.setdefault("PYTHONUTF8", "1")
    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        shell=False,
        env=env,
        **windows_subprocess_kwargs(),
    )
    output = "\n".join(part for part in (proc.stdout.strip(), proc.stderr.strip()) if part)
    return proc.returncode, output


def npm_executable() -> str:
    if sys.platform == "win32":
        for name in ("npm.cmd", "npm"):
            found = shutil.which(name)
            if found:
                return found
    return shutil.which("npm") or "npm"


def npx_executable() -> str:
    if sys.platform == "win32":
        for name in ("npx.cmd", "npx"):
            found = shutil.which(name)
            if found:
                return found
    return shutil.which("npx") or "npx"


def parse_git_porcelain(output: str) -> list[str]:
    files: list[str] = []
    for raw_line in output.splitlines():
        if not raw_line.strip():
            continue
        # Preserve status prefix of length 3 ("XY ") when present
        entry = raw_line[3:].strip() if len(raw_line) > 3 else raw_line.strip()
        if " -> " in entry:
            entry = entry.split(" -> ", 1)[1].strip()
        entry = entry.strip('"')
        if entry:
            files.append(entry)
    return files


def generate_auto_notes(changed_files: list[str], version: str) -> dict[str, str]:
    version_files = {
        "package.json",
        "package-lock.json",
        "src-tauri/tauri.conf.json",
        "src-tauri/Cargo.toml",
        "src-tauri/Cargo.lock",
        "src/i18n.ts",
        "src/services/updateCatalog.ts",
        ".github/release-manifest.json",
    }
    meaningful = [f.replace("\\", "/") for f in changed_files if f.replace("\\", "/") not in version_files]

    ar_items: list[str] = []
    en_items: list[str] = []
    seen_ar: set[str] = set()
    seen_en: set[str] = set()

    for rel in meaningful:
        for prefix, ar_text, en_text in PATH_HIGHLIGHTS:
            if rel == prefix or rel.startswith(prefix):
                if ar_text not in seen_ar:
                    seen_ar.add(ar_text)
                    ar_items.append(ar_text)
                if en_text not in seen_en:
                    seen_en.add(en_text)
                    en_items.append(en_text)

    if not ar_items:
        count = len(meaningful) if meaningful else len(changed_files)
        if count > 0:
            ar_items = [f"تحسينات وتحديثات عامة في النظام ({count} ملفات محدّثة)"]
            en_items = [f"General system improvements and updates ({count} updated files)"]
        else:
            ar_items = [f"إصدار الصيانة والتحسينات للنسخة {version}"]
            en_items = [f"Maintenance and stability release v{version}"]

    title_ar = f"تحديث Fatora ERP — الإصدار {version}"
    title_en = f"Fatora ERP Update — v{version}"

    if len(ar_items) == 1:
        title_ar = ar_items[0]
        title_en = en_items[0]

    return {
        "title_ar": title_ar,
        "title_en": title_en,
        "features_ar": " | ".join(ar_items[:6]),
        "features_en": " | ".join(en_items[:6]),
        "fixes_ar": "تحسين الاستقرار العام وتطبيق فحوصات الجودة قبل النشر",
        "fixes_en": "Improved overall stability and verified release quality checks",
    }


def read_local_state(root_dir: Path) -> dict[str, object]:
    pkg_path = root_dir / "package.json"
    tauri_path = root_dir / "src-tauri" / "tauri.conf.json"
    cargo_path = root_dir / "src-tauri" / "Cargo.toml"
    manifest_path = root_dir / ".github" / "release-manifest.json"

    pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    tauri = json.loads(tauri_path.read_text(encoding="utf-8"))
    cargo_txt = cargo_path.read_text(encoding="utf-8")
    cargo_match = re.search(r'(?m)^version\s*=\s*"([^"]+)"', cargo_txt)
    cargo_ver = cargo_match.group(1) if cargo_match else ""

    manifest: dict[str, object] = {}
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    rc_status, status_out = run_cmd(build_git_cmd(["status", "--porcelain"]), cwd=root_dir, timeout=30)
    changed_files = parse_git_porcelain(status_out) if rc_status == 0 else []

    rc_head, head_out = run_cmd(build_git_cmd(["rev-parse", "--short", "HEAD"]), cwd=root_dir, timeout=20)
    head_sha = head_out.strip() if rc_head == 0 else ""

    rc_tags, tags_out = run_cmd(build_git_cmd(["tag", "-l"]), cwd=root_dir, timeout=20)
    local_tags = {t.strip() for t in tags_out.splitlines() if t.strip()} if rc_tags == 0 else set()

    return {
        "package_version": str(pkg.get("version", "")),
        "tauri_version": str(tauri.get("version", "")),
        "cargo_version": cargo_ver,
        "manifest": manifest,
        "changed_files": changed_files,
        "forbidden_files": find_forbidden_paths(changed_files),
        "head_sha": head_sha,
        "local_tags": local_tags,
    }


def fetch_live_latest(channel: str = "stable", timeout: int = 12) -> tuple[bool, dict[str, object] | str]:
    ts = int(time.time())
    url = f"https://raw.githubusercontent.com/{RELEASES_OWNER_REPO}/main/channels/{channel}/latest.json?t={ts}"
    req = urllib.request.Request(
        url,
        headers={
            "Cache-Control": "no-cache",
            "Pragma": "no-cache",
            "User-Agent": "Fatora-Release-Publisher/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return False, f"HTTP {resp.status}"
            data = json.loads(resp.read().decode("utf-8"))
            return True, data
    except urllib.error.HTTPError as err:
        return False, f"HTTP {err.code}"
    except Exception as err:  # noqa: BLE001
        return False, str(err)


def fetch_remote_tags(root_dir: Path) -> set[str]:
    rc, out = run_cmd(build_git_cmd(["ls-remote", "--tags", "origin"], remote=True), cwd=root_dir, timeout=30)
    if rc != 0:
        return set()
    tags: set[str] = set()
    for line in out.splitlines():
        if "\trefs/tags/" in line:
            ref = line.split("\trefs/tags/", 1)[1].strip()
            if ref.endswith("^{}"):
                ref = ref[:-3]
            tags.add(ref)
    return tags


def update_release_files(
    root_dir: Path,
    version: str,
    channel: str,
    update_type: str,
    min_compatible_version: str,
    deadline_utc: str,
    title_ar: str,
    title_en: str,
    features_ar: str,
    features_en: str,
    fixes_ar: str,
    fixes_en: str,
    support_url: str,
    support_contact: str,
) -> list[Path]:
    clean_ver = parse_semver(version).raw
    touched: list[Path] = []

    # 1. package.json
    pkg_path = root_dir / "package.json"
    pkg_data = json.loads(pkg_path.read_text(encoding="utf-8"))
    pkg_data["version"] = clean_ver
    pkg_path.write_text(json.dumps(pkg_data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    touched.append(pkg_path)

    # 2. package-lock.json
    lock_path = root_dir / "package-lock.json"
    if lock_path.exists():
        lock_data = json.loads(lock_path.read_text(encoding="utf-8"))
        lock_data["version"] = clean_ver
        packages = lock_data.get("packages")
        if isinstance(packages, dict) and isinstance(packages.get(""), dict):
            packages[""]["version"] = clean_ver
        lock_path.write_text(json.dumps(lock_data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        touched.append(lock_path)

    # 3. src-tauri/tauri.conf.json
    tauri_path = root_dir / "src-tauri" / "tauri.conf.json"
    tauri_data = json.loads(tauri_path.read_text(encoding="utf-8"))
    tauri_data["version"] = clean_ver
    tauri_path.write_text(json.dumps(tauri_data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    touched.append(tauri_path)

    # 4. src-tauri/Cargo.toml (surgical replacement inside [package])
    cargo_path = root_dir / "src-tauri" / "Cargo.toml"
    cargo_txt = cargo_path.read_text(encoding="utf-8")
    new_cargo_txt, n_cargo = re.subn(
        r'(?ms)(^\[package\][^\[]*?^version\s*=\s*")[^"]+(")',
        rf"\g<1>{clean_ver}\g<2>",
        cargo_txt,
        count=1,
    )
    if n_cargo != 1:
        raise RuntimeError("تعذر تحديث رقم الإصدار داخل src-tauri/Cargo.toml")
    cargo_path.write_text(new_cargo_txt, encoding="utf-8")
    touched.append(cargo_path)

    # 5. src/i18n.ts (both en & ar app.version blocks)
    i18n_path = root_dir / "src" / "i18n.ts"
    if i18n_path.exists():
        i18n_txt = i18n_path.read_text(encoding="utf-8")
        new_i18n_txt, n_i18n = re.subn(
            r"(app:\s*\{[^}]*?version:\s*')v[^']+(')",
            rf"\g<1>v{clean_ver}\g<2>",
            i18n_txt,
            flags=re.DOTALL,
        )
        if n_i18n < 2:
            raise RuntimeError(f"Expected at least 2 app.version blocks in src/i18n.ts, found {n_i18n}")
        i18n_path.write_text(new_i18n_txt, encoding="utf-8")
        touched.append(i18n_path)

    # 6. src/services/updateCatalog.ts
    catalog_ts_path = root_dir / "src" / "services" / "updateCatalog.ts"
    if catalog_ts_path.exists():
        cat_txt = catalog_ts_path.read_text(encoding="utf-8")
        new_cat_txt, n_cat = re.subn(
            r"(export const APP_VERSION\s*=\s*typeof __APP_VERSION__ !== 'undefined' \? __APP_VERSION__ : ')[^']+(';)",
            rf"\g<1>{clean_ver}\g<2>",
            cat_txt,
            count=1,
        )
        if n_cat == 1:
            catalog_ts_path.write_text(new_cat_txt, encoding="utf-8")
            touched.append(catalog_ts_path)

    # 7. .github/release-manifest.json
    manifest_path = root_dir / ".github" / "release-manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_obj = {
        "version": clean_ver,
        "channel": channel,
        "update_type": update_type,
        "min_compatible_version": min_compatible_version.strip(),
        "deadline_utc": deadline_utc.strip(),
        "title_ar": title_ar.strip(),
        "title_en": title_en.strip(),
        "features_ar": features_ar.strip(),
        "features_en": features_en.strip(),
        "fixes_ar": fixes_ar.strip(),
        "fixes_en": fixes_en.strip(),
        "support_url": support_url.strip() or DEFAULT_SUPPORT_URL,
        "support_contact": support_contact.strip() or DEFAULT_SUPPORT_CONTACT,
    }
    manifest_path.write_text(json.dumps(manifest_obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    touched.append(manifest_path)

    return touched


def snapshot_files(paths: list[Path]) -> dict[Path, bytes | None]:
    snap: dict[Path, bytes | None] = {}
    for p in paths:
        snap[p] = p.read_bytes() if p.exists() else None
    return snap


def restore_snapshot(snap: dict[Path, bytes | None]) -> None:
    for p, content in snap.items():
        if content is None:
            if p.exists():
                p.unlink()
        else:
            p.write_bytes(content)


def run_self_test() -> int:
    assert parse_semver("v1.0.3").raw == "1.0.3"
    assert bump_semver("1.0.3", "patch") == "1.0.4"
    assert bump_semver("1.0.3", "minor") == "1.1.0"
    assert bump_semver("1.0.3", "major") == "2.0.0"
    assert compare_semver("1.10.0", "1.9.0") == 1
    assert compare_semver("1.0.3", "1.0.3") == 0
    assert compare_semver("1.0.3-beta.1", "1.0.3") == -1

    flagged = find_forbidden_paths(
        [
            "src/pages/Sales.tsx",
            ".env",
            ".env.local",
            "keys/fatora-updater.key",
            "Backup20.bak",
            "fatora-updater-secret.txt",
        ]
    )
    assert flagged == [
        ".env",
        ".env.local",
        "keys/fatora-updater.key",
        "Backup20.bak",
        "fatora-updater-secret.txt",
    ], f"Unexpected flagged: {flagged}"

    notes = generate_auto_notes(["src/pages/Sales.tsx", "src/pages/Reports.tsx", "package.json"], "1.0.4")
    assert "المبيعات" in notes["features_ar"], f"Unexpected features_ar: {notes['features_ar']}"
    assert "reports" in notes["features_en"].lower(), f"Unexpected features_en: {notes['features_en']}"

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "src-tauri").mkdir(parents=True)
        (root / "src" / "services").mkdir(parents=True)
        (root / ".github").mkdir(parents=True)

        (root / "package.json").write_text('{"name":"fatora-erp","version":"1.0.3"}\n', encoding="utf-8")
        (root / "package-lock.json").write_text(
            '{"name":"fatora-erp","version":"1.0.3","packages":{"":{"name":"fatora-erp","version":"1.0.3"}}}\n',
            encoding="utf-8",
        )
        (root / "src-tauri" / "tauri.conf.json").write_text(
            '{"productName":"Fatora","version":"1.0.3"}\n', encoding="utf-8"
        )
        (root / "src-tauri" / "Cargo.toml").write_text(
            '[package]\nname = "fatora_erp"\nversion = "1.0.3"\n\n[dependencies]\nserde = "1.0"\n',
            encoding="utf-8",
        )
        (root / "src" / "i18n.ts").write_text(
            "const r = {\n  en: { translation: { app: { name: 'Fatora ERP', version: 'v1.0.3' } } },\n"
            "  ar: { translation: { app: { name: 'Fatora ERP', version: 'v1.0.3' } } }\n};\n",
            encoding="utf-8",
        )
        (root / "src" / "services" / "updateCatalog.ts").write_text(
            "export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.3';\n",
            encoding="utf-8",
        )

        managed = [
            root / "package.json",
            root / "package-lock.json",
            root / "src-tauri" / "tauri.conf.json",
            root / "src-tauri" / "Cargo.toml",
            root / "src" / "i18n.ts",
            root / "src" / "services" / "updateCatalog.ts",
            root / ".github" / "release-manifest.json",
        ]
        snap = snapshot_files(managed)

        update_release_files(
            root_dir=root,
            version="1.0.4",
            channel="stable",
            update_type="normal",
            min_compatible_version="",
            deadline_utc="",
            title_ar="تحديث تجريبي",
            title_en="Test Update",
            features_ar="ميزة",
            features_en="Feature",
            fixes_ar="إصلاح",
            fixes_en="Fix",
            support_url=DEFAULT_SUPPORT_URL,
            support_contact=DEFAULT_SUPPORT_CONTACT,
        )

        assert json.loads((root / "package.json").read_text(encoding="utf-8"))["version"] == "1.0.4"
        assert json.loads((root / "package-lock.json").read_text(encoding="utf-8"))["packages"][""]["version"] == "1.0.4"
        assert json.loads((root / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))["version"] == "1.0.4"
        assert 'version = "1.0.4"' in (root / "src-tauri" / "Cargo.toml").read_text(encoding="utf-8")
        assert (root / "src" / "i18n.ts").read_text(encoding="utf-8").count("'v1.0.4'") == 2
        assert "'1.0.4'" in (root / "src" / "services" / "updateCatalog.ts").read_text(encoding="utf-8")
        assert json.loads((root / ".github" / "release-manifest.json").read_text(encoding="utf-8"))["version"] == "1.0.4"

        restore_snapshot(snap)
        assert json.loads((root / "package.json").read_text(encoding="utf-8"))["version"] == "1.0.3"
        assert not (root / ".github" / "release-manifest.json").exists()

    print("SELF-TEST PASSED")
    return 0


class ReleasePublisherApp:
    def __init__(self, root: "tk.Tk", repo_dir: Path) -> None:
        self.root = root
        self.repo_dir = repo_dir
        self.log_queue: queue.Queue[tuple[str, str]] = queue.Queue()
        self.stop_monitor = threading.Event()
        self.is_running = False
        self.local_state: dict[str, object] = {}
        self.remote_tags: set[str] = set()
        self.support_url = DEFAULT_SUPPORT_URL
        self.support_contact = DEFAULT_SUPPORT_CONTACT

        self.root.title("Fatora ERP — ناشر التحديثات السريع (One-Click Publisher)")
        self.root.geometry("980x780")
        self.root.minsize(860, 680)
        self.root.configure(bg="#0F172A")

        self._setup_styles()
        self._build_ui()
        self._poll_queue()
        self.refresh_status()

    def _setup_styles(self) -> None:
        style = ttk.Style()
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass

        style.configure("Main.TFrame", background="#0F172A")
        style.configure("Card.TFrame", background="#1E293B", relief="flat")
        style.configure("CardTitle.TLabel", background="#1E293B", foreground="#F8FAFC", font=("Segoe UI", 10, "bold"))
        style.configure("CardText.TLabel", background="#1E293B", foreground="#CBD5E1", font=("Segoe UI", 9))
        style.configure("Dark.TCheckbutton", background="#1E293B", foreground="#E2E8F0", font=("Segoe UI", 9))
        style.configure("Dark.TRadiobutton", background="#1E293B", foreground="#E2E8F0", font=("Segoe UI", 9))
        style.configure("Green.Horizontal.TProgressbar", troughcolor="#0F172A", background="#10B981")

    def _build_ui(self) -> None:
        # Top Header
        header = tk.Frame(self.root, bg="#0B2447", padx=18, pady=12)
        header.pack(fill="x")

        title_frame = tk.Frame(header, bg="#0B2447")
        title_frame.pack(side="right", fill="y")
        tk.Label(
            title_frame,
            text="🚀 ناشر تحديثات Fatora ERP",
            bg="#0B2447",
            fg="#FFFFFF",
            font=("Segoe UI", 15, "bold"),
        ).pack(anchor="e")
        tk.Label(
            title_frame,
            text="بضغطة زر: فحص الجودة، توحيد الإصدار، الرفع لـ GitHub، وإرسال التحديث لأجهزة العملاء",
            bg="#0B2447",
            fg="#93C5FD",
            font=("Segoe UI", 9),
        ).pack(anchor="e")

        badges_frame = tk.Frame(header, bg="#0B2447")
        badges_frame.pack(side="left", fill="y")

        self.local_ver_lbl = tk.Label(
            badges_frame,
            text="المحلي: ...",
            bg="#1E3A8A",
            fg="#FFFFFF",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=4,
        )
        self.local_ver_lbl.pack(side="left", padx=(0, 8))

        self.live_ver_lbl = tk.Label(
            badges_frame,
            text="العملاء الآن: جاري الفحص...",
            bg="#065F46",
            fg="#ECFDF5",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=4,
        )
        self.live_ver_lbl.pack(side="left", padx=(0, 8))

        self.refresh_btn = tk.Button(
            badges_frame,
            text="🔄 تحديث الحالة",
            command=self.refresh_status,
            bg="#334155",
            fg="#F8FAFC",
            activebackground="#475569",
            activeforeground="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=4,
            cursor="hand2",
        )
        self.refresh_btn.pack(side="left")

        # Main container
        body = tk.Frame(self.root, bg="#0F172A", padx=16, pady=12)
        body.pack(fill="both", expand=True)

        # Row 1: Version & Policy Card
        top_card = tk.Frame(body, bg="#1E293B", padx=14, pady=10, highlightbackground="#334155", highlightthickness=1)
        top_card.pack(fill="x", pady=(0, 10))

        row1 = tk.Frame(top_card, bg="#1E293B")
        row1.pack(fill="x")

        self.bump_var = tk.StringVar(value="patch")
        self.custom_ver_var = tk.StringVar(value="")
        self.channel_var = tk.StringVar(value="stable")
        self.update_type_var = tk.StringVar(value="normal")
        self.min_compat_var = tk.StringVar(value="")
        self.deadline_var = tk.StringVar(value="")

        # Right side: Bump selection (RTL friendly)
        bump_box = tk.Frame(row1, bg="#1E293B")
        bump_box.pack(side="right", padx=(10, 0))
        tk.Label(bump_box, text="رقم الإصدار الجديد:", bg="#1E293B", fg="#F8FAFC", font=("Segoe UI", 9, "bold")).pack(
            side="right", padx=(6, 0)
        )

        self.custom_entry = tk.Entry(
            bump_box,
            textvariable=self.custom_ver_var,
            width=11,
            bg="#0F172A",
            fg="#38BDF8",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Consolas", 10, "bold"),
            justify="center",
        )
        self.custom_entry.pack(side="right", padx=(6, 6))
        self.custom_entry.bind("<FocusIn>", lambda _e: self.bump_var.set("custom"))

        for val, label in (("custom", "مخصص"), ("major", "Major"), ("minor", "Minor"), ("patch", "Patch")):
            rb = ttk.Radiobutton(
                bump_box,
                text=label,
                value=val,
                variable=self.bump_var,
                style="Dark.TRadiobutton",
                command=self._on_bump_changed,
            )
            rb.pack(side="right", padx=4)

        # Left side: Channel & Type
        policy_box = tk.Frame(row1, bg="#1E293B")
        policy_box.pack(side="left")
        tk.Label(policy_box, text="القناة:", bg="#1E293B", fg="#CBD5E1", font=("Segoe UI", 9)).pack(side="left", padx=(0, 4))
        channel_menu = ttk.Combobox(
            policy_box, textvariable=self.channel_var, values=("stable", "beta"), state="readonly", width=8
        )
        channel_menu.pack(side="left", padx=(0, 12))
        channel_menu.bind("<<ComboboxSelected>>", lambda _e: self._fetch_live_async())

        tk.Label(policy_box, text="النوع:", bg="#1E293B", fg="#CBD5E1", font=("Segoe UI", 9)).pack(side="left", padx=(0, 4))
        type_menu = ttk.Combobox(
            policy_box, textvariable=self.update_type_var, values=("normal", "mandatory"), state="readonly", width=10
        )
        type_menu.pack(side="left")
        type_menu.bind("<<ComboboxSelected>>", lambda _e: self._toggle_mandatory_fields())

        # Mandatory policy row (hidden unless mandatory)
        self.mandatory_row = tk.Frame(top_card, bg="#1E293B")
        tk.Label(
            self.mandatory_row, text="أقل نسخة متوافقة (Min Compat):", bg="#1E293B", fg="#FBBF24", font=("Segoe UI", 9)
        ).pack(side="right", padx=(6, 0))
        tk.Entry(
            self.mandatory_row,
            textvariable=self.min_compat_var,
            width=12,
            bg="#0F172A",
            fg="#F8FAFC",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Consolas", 9),
        ).pack(side="right", padx=(12, 6))
        tk.Label(
            self.mandatory_row, text="الموعد النهائي UTC (Deadline):", bg="#1E293B", fg="#FBBF24", font=("Segoe UI", 9)
        ).pack(side="right", padx=(6, 0))
        tk.Entry(
            self.mandatory_row,
            textvariable=self.deadline_var,
            width=24,
            bg="#0F172A",
            fg="#F8FAFC",
            insertbackground="#FFFFFF",
            relief="flat",
            font=("Consolas", 9),
        ).pack(side="right", padx=(6, 6))

        # Changed files summary line
        self.changes_lbl = tk.Label(
            top_card,
            text="جاري فحص التعديلات المحلية...",
            bg="#1E293B",
            fg="#94A3B8",
            font=("Segoe UI", 9),
            anchor="e",
            justify="right",
        )
        self.changes_lbl.pack(fill="x", pady=(8, 0))

        # Row 2: Bilingual Release Notes Card
        notes_card = tk.Frame(body, bg="#1E293B", padx=14, pady=10, highlightbackground="#334155", highlightthickness=1)
        notes_card.pack(fill="x", pady=(0, 10))

        notes_hdr = tk.Frame(notes_card, bg="#1E293B")
        notes_hdr.pack(fill="x", pady=(0, 6))
        tk.Label(
            notes_hdr,
            text="📝 ملاحظات الإصدار (مملوءة تلقائيًا — يمكنك تعديلها أو الإرسال مباشرة)",
            bg="#1E293B",
            fg="#F8FAFC",
            font=("Segoe UI", 9, "bold"),
        ).pack(side="right")
        tk.Button(
            notes_hdr,
            text="✨ تلخيص تلقائي من التعديلات",
            command=self._autofill_notes_from_git,
            bg="#334155",
            fg="#E2E8F0",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=8,
            pady=2,
            cursor="hand2",
        ).pack(side="left")

        grid = tk.Frame(notes_card, bg="#1E293B")
        grid.pack(fill="x")
        grid.columnconfigure(0, weight=1)
        grid.columnconfigure(1, weight=1)

        self.title_ar_var = tk.StringVar()
        self.title_en_var = tk.StringVar()
        self.features_ar_var = tk.StringVar()
        self.features_en_var = tk.StringVar()
        self.fixes_ar_var = tk.StringVar()
        self.fixes_en_var = tk.StringVar()

        fields = [
            (0, 1, "عنوان التحديث (عربي):", self.title_ar_var, "right"),
            (0, 0, "Release Title (English):", self.title_en_var, "left"),
            (1, 1, "المزايا الجديدة (افصل بـ |):", self.features_ar_var, "right"),
            (1, 0, "New Features (separate with |):", self.features_en_var, "left"),
            (2, 1, "الإصلاحات والتحسينات (افصل بـ |):", self.fixes_ar_var, "right"),
            (2, 0, "Fixes & Improvements (separate with |):", self.fixes_en_var, "left"),
        ]
        for r, c, lbl_text, var, justify in fields:
            cell = tk.Frame(grid, bg="#1E293B")
            cell.grid(row=r, column=c, sticky="ew", padx=6, pady=3)
            tk.Label(
                cell,
                text=lbl_text,
                bg="#1E293B",
                fg="#CBD5E1",
                font=("Segoe UI", 8, "bold"),
                anchor="e" if justify == "right" else "w",
            ).pack(fill="x")
            tk.Entry(
                cell,
                textvariable=var,
                bg="#0F172A",
                fg="#F8FAFC",
                insertbackground="#FFFFFF",
                relief="flat",
                font=("Segoe UI", 9),
                justify=justify,
            ).pack(fill="x", ipady=4)

        # Row 3: Options & Big One-Click CTA
        ctrl_card = tk.Frame(body, bg="#1E293B", padx=14, pady=10, highlightbackground="#334155", highlightthickness=1)
        ctrl_card.pack(fill="x", pady=(0, 10))

        self.run_gates_var = tk.BooleanVar(value=True)
        self.sync_locks_var = tk.BooleanVar(value=True)
        self.monitor_live_var = tk.BooleanVar(value=True)

        opts_row = tk.Frame(ctrl_card, bg="#1E293B")
        opts_row.pack(fill="x", pady=(0, 8))
        ttk.Checkbutton(
            opts_row,
            text="تشغيل بوابة الجودة قبل الرفع (i18n, lint, typecheck, test, build, security)",
            variable=self.run_gates_var,
            style="Dark.TCheckbutton",
        ).pack(side="right", padx=(10, 0))
        ttk.Checkbutton(
            opts_row,
            text="مزامنة Cargo.lock تلقائيًا عند تعديل Rust",
            variable=self.sync_locks_var,
            style="Dark.TCheckbutton",
        ).pack(side="right", padx=10)
        ttk.Checkbutton(
            opts_row,
            text="متابعة البناء تلقائيًا حتى وصول التحديث للعملاء",
            variable=self.monitor_live_var,
            style="Dark.TCheckbutton",
        ).pack(side="right", padx=10)

        btn_row = tk.Frame(ctrl_card, bg="#1E293B")
        btn_row.pack(fill="x")

        self.publish_btn = tk.Button(
            btn_row,
            text="🚀 فحص ونشر التحديث للعملاء الآن",
            command=self.start_publish,
            bg="#059669",
            fg="#FFFFFF",
            activebackground="#047857",
            activeforeground="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 12, "bold"),
            padx=20,
            pady=9,
            cursor="hand2",
        )
        self.publish_btn.pack(side="right")

        self.stop_btn = tk.Button(
            btn_row,
            text="⏹ إيقاف المتابعة",
            command=self._request_stop_monitor,
            bg="#B91C1C",
            fg="#FFFFFF",
            activebackground="#991B1B",
            relief="flat",
            font=("Segoe UI", 9, "bold"),
            padx=12,
            pady=8,
            state="disabled",
            cursor="hand2",
        )
        self.stop_btn.pack(side="right", padx=(0, 10))

        tk.Button(
            btn_row,
            text="🌐 صفحة البناء (GitHub Actions)",
            command=lambda: webbrowser.open(ACTIONS_WORKFLOW_URL),
            bg="#1D4ED8",
            fg="#FFFFFF",
            relief="flat",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=8,
            cursor="hand2",
        ).pack(side="left", padx=(6, 0))

        tk.Button(
            btn_row,
            text="📦 الإصدارات العامة",
            command=lambda: webbrowser.open(PUBLIC_RELEASES_URL),
            bg="#334155",
            fg="#F8FAFC",
            relief="flat",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=8,
            cursor="hand2",
        ).pack(side="left")

        # Progress bar & status
        prog_frame = tk.Frame(body, bg="#0F172A")
        prog_frame.pack(fill="x", pady=(0, 6))
        self.status_lbl = tk.Label(
            prog_frame, text="جاهز للنشر.", bg="#0F172A", fg="#94A3B8", font=("Segoe UI", 9, "bold"), anchor="e"
        )
        self.status_lbl.pack(fill="x")
        self.progress = ttk.Progressbar(
            prog_frame, mode="determinate", maximum=100, style="Green.Horizontal.TProgressbar"
        )
        self.progress.pack(fill="x", pady=(4, 0))

        # Live Log Output
        self.log_box = scrolledtext.ScrolledText(
            body,
            height=13,
            bg="#020617",
            fg="#E2E8F0",
            font=("Consolas", 9),
            relief="flat",
            state="disabled",
            wrap="word",
        )
        self.log_box.pack(fill="both", expand=True)
        self.log_box.tag_config("info", foreground="#CBD5E1")
        self.log_box.tag_config("step", foreground="#38BDF8", font=("Consolas", 9, "bold"))
        self.log_box.tag_config("ok", foreground="#34D399", font=("Consolas", 9, "bold"))
        self.log_box.tag_config("warn", foreground="#FBBF24")
        self.log_box.tag_config("err", foreground="#F87171", font=("Consolas", 9, "bold"))

    def _log(self, msg: str, tag: str = "info") -> None:
        stamp = datetime.now().strftime("%H:%M:%S")
        self.log_queue.put(("log", f"[{stamp}] {msg}\n|{tag}"))

    def _set_status(self, text: str, pct: int | None = None) -> None:
        self.log_queue.put(("status", f"{text}|{'' if pct is None else pct}"))

    def _poll_queue(self) -> None:
        while not self.log_queue.empty():
            kind, payload = self.log_queue.get_nowait()
            if kind == "log":
                msg, tag = payload.rsplit("|", 1)
                self.log_box.configure(state="normal")
                self.log_box.insert("end", msg, tag)
                self.log_box.see("end")
                self.log_box.configure(state="disabled")
            elif kind == "status":
                text, pct_s = payload.split("|", 1)
                self.status_lbl.configure(text=text)
                if pct_s:
                    self.progress["value"] = int(pct_s)
            elif kind == "live_ver":
                ok, text = payload.split("|", 1)
                self.live_ver_lbl.configure(text=text, bg="#065F46" if ok == "1" else "#7C2D12")
            elif kind == "done":
                ok_flag, summary = payload.split("|", 1)
                self.is_running = False
                self.publish_btn.configure(state="normal", bg="#059669")
                self.refresh_btn.configure(state="normal")
                self.stop_btn.configure(state="disabled")
                self.refresh_status()
                if ok_flag == "1":
                    messagebox.showinfo("تم بنجاح", summary)
                else:
                    messagebox.showerror("توقف النشر", summary)
        self.root.after(120, self._poll_queue)

    def refresh_status(self) -> None:
        try:
            self.local_state = read_local_state(self.repo_dir)
        except Exception as err:  # noqa: BLE001
            self._log(f"خطأ في قراءة حالة المشروع: {err}", "err")
            return

        pkg_ver = str(self.local_state.get("package_version", "0.0.0"))
        tauri_ver = str(self.local_state.get("tauri_version", ""))
        cargo_ver = str(self.local_state.get("cargo_version", ""))
        sha = str(self.local_state.get("head_sha", ""))
        changed = list(self.local_state.get("changed_files", []))
        forbidden = list(self.local_state.get("forbidden_files", []))

        mismatch = "" if (pkg_ver == tauri_ver == cargo_ver) else " ⚠"
        self.local_ver_lbl.configure(text=f"المحلي: v{pkg_ver} ({sha}){mismatch}")

        manifest = self.local_state.get("manifest", {})
        if isinstance(manifest, dict):
            self.support_url = str(manifest.get("support_url") or DEFAULT_SUPPORT_URL)
            self.support_contact = str(manifest.get("support_contact") or DEFAULT_SUPPORT_CONTACT)

        if self.bump_var.get() != "custom":
            self._on_bump_changed()

        if forbidden:
            self.changes_lbl.configure(
                text=f"⛔ تحذير أمان: توجد ملفات محظورة من الرفع: {', '.join(forbidden)}",
                fg="#F87171",
            )
        elif changed:
            preview = ", ".join(changed[:5]) + (" ..." if len(changed) > 5 else "")
            self.changes_lbl.configure(
                text=f"📦 عدد الملفات المعدّلة محليًا: {len(changed)} ({preview})",
                fg="#34D399",
            )
        else:
            self.changes_lbl.configure(
                text="✔ مجلد العمل نظيف حاليًا — يمكنك نشر نسخة صيانة أو إجراء تعديلات ثم النشر.",
                fg="#94A3B8",
            )

        if not self.title_ar_var.get().strip():
            self._autofill_notes_from_git()

        self._fetch_live_async()

    def _on_bump_changed(self) -> None:
        base_ver = str(self.local_state.get("package_version") or "1.0.0")
        mode = self.bump_var.get()
        if mode in ("patch", "minor", "major"):
            try:
                next_ver = bump_semver(base_ver, mode)
            except ValueError:
                next_ver = base_ver
            self.custom_ver_var.set(next_ver)

    def _toggle_mandatory_fields(self) -> None:
        if self.update_type_var.get() == "mandatory":
            if not self.min_compat_var.get().strip():
                self.min_compat_var.set(self.custom_ver_var.get().strip())
            if not self.deadline_var.get().strip():
                dl = (datetime.now(timezone.utc) + timedelta(hours=72)).strftime("%Y-%m-%dT%H:%M:%SZ")
                self.deadline_var.set(dl)
            self.mandatory_row.pack(fill="x", pady=(8, 0))
        else:
            self.mandatory_row.pack_forget()

    def _autofill_notes_from_git(self) -> None:
        changed = list(self.local_state.get("changed_files", []))
        target_ver = self.custom_ver_var.get().strip() or str(self.local_state.get("package_version") or "1.0.0")
        notes = generate_auto_notes(changed, target_ver)
        self.title_ar_var.set(notes["title_ar"])
        self.title_en_var.set(notes["title_en"])
        self.features_ar_var.set(notes["features_ar"])
        self.features_en_var.set(notes["features_en"])
        self.fixes_ar_var.set(notes["fixes_ar"])
        self.fixes_en_var.set(notes["fixes_en"])

    def _fetch_live_async(self) -> None:
        channel = self.channel_var.get() or "stable"

        def worker() -> None:
            ok, payload = fetch_live_latest(channel=channel)
            if ok and isinstance(payload, dict):
                ver = payload.get("version", "?")
                self.log_queue.put(("live_ver", f"1|العملاء الآن ({channel}): v{ver}"))
            else:
                self.log_queue.put(("live_ver", f"0|العملاء ({channel}): غير متاح ({payload})"))

        threading.Thread(target=worker, daemon=True).start()

    def _request_stop_monitor(self) -> None:
        self.stop_monitor.set()
        self._log("تم طلب إيقاف المتابعة الحية — يمكنك إكمال المتابعة من صفحة GitHub Actions.", "warn")

    def start_publish(self) -> None:
        if self.is_running:
            return

        target_ver_raw = self.custom_ver_var.get().strip()
        try:
            target_ver = parse_semver(target_ver_raw).raw
        except ValueError as err:
            messagebox.showerror("رقم إصدار غير صالح", str(err))
            return

        forbidden = list(self.local_state.get("forbidden_files", []))
        if forbidden:
            messagebox.showerror(
                "ملفات حساسة محظورة",
                f"يرجى إزالة أو تجاهل الملفات التالية قبل النشر:\n{', '.join(forbidden)}",
            )
            return

        local_tags = set(self.local_state.get("local_tags", set()))
        if f"v{target_ver}" in local_tags:
            messagebox.showerror(
                "رقم إصدار مستخدم مسبقًا",
                f"الوسم v{target_ver} موجود بالفعل محليًا! اختر رقم إصدار أحدث (مثل {bump_semver(target_ver, 'patch')}).",
            )
            return

        update_type = self.update_type_var.get()
        min_compat = self.min_compat_var.get().strip()
        deadline = self.deadline_var.get().strip()
        if update_type == "mandatory":
            try:
                if min_compat:
                    min_compat = parse_semver(min_compat).raw
                else:
                    raise ValueError("يجب تحديد min_compatible_version للتحديث الإلزامي")
            except ValueError as err:
                messagebox.showerror("بيانات التحديث الإلزامي غير مكتملة", str(err))
                return
            if not deadline:
                messagebox.showerror("بيانات التحديث الإلزامي غير مكتملة", "يجب إدخال deadline_utc للتحديث الإلزامي.")
                return

        if not self.title_ar_var.get().strip() or not self.title_en_var.get().strip():
            self._autofill_notes_from_git()

        params = {
            "version": target_ver,
            "channel": self.channel_var.get(),
            "update_type": update_type,
            "min_compat": min_compat,
            "deadline": deadline,
            "title_ar": self.title_ar_var.get().strip(),
            "title_en": self.title_en_var.get().strip(),
            "features_ar": self.features_ar_var.get().strip() or f"تحديث وتحسينات الإصدار {target_ver}",
            "features_en": self.features_en_var.get().strip() or f"Release v{target_ver} updates and improvements",
            "fixes_ar": self.fixes_ar_var.get().strip(),
            "fixes_en": self.fixes_en_var.get().strip(),
            "run_gates": self.run_gates_var.get(),
            "sync_locks": self.sync_locks_var.get(),
            "monitor_live": self.monitor_live_var.get(),
        }

        self.is_running = True
        self.stop_monitor.clear()
        self.publish_btn.configure(state="disabled", bg="#475569")
        self.refresh_btn.configure(state="disabled")
        self.stop_btn.configure(state="normal")
        self.progress["value"] = 0

        threading.Thread(target=self._publish_worker, args=(params,), daemon=True).start()

    def _publish_worker(self, params: dict[str, object]) -> None:
        version = str(params["version"])
        channel = str(params["channel"])
        tag = f"v{version}"
        managed_paths = [
            self.repo_dir / "package.json",
            self.repo_dir / "package-lock.json",
            self.repo_dir / "src-tauri" / "tauri.conf.json",
            self.repo_dir / "src-tauri" / "Cargo.toml",
            self.repo_dir / "src-tauri" / "Cargo.lock",
            self.repo_dir / "src" / "i18n.ts",
            self.repo_dir / "src" / "services" / "updateCatalog.ts",
            self.repo_dir / ".github" / "release-manifest.json",
        ]
        snap = snapshot_files(managed_paths)
        committed = False

        try:
            self._set_status("1/6 التحقق من الوسوم البعيدة...", 8)
            self._log(f"▶ بدء نشر الإصدار {tag} على القناة {channel}", "step")
            remote_tags = fetch_remote_tags(self.repo_dir)
            if tag in remote_tags:
                raise RuntimeError(f"الوسم {tag} موجود بالفعل على GitHub! يرجى اختيار رقم إصدار أحدث.")

            self._set_status("2/6 تحديث أرقام الإصدار وبيان الإصدار...", 18)
            update_release_files(
                root_dir=self.repo_dir,
                version=version,
                channel=channel,
                update_type=str(params["update_type"]),
                min_compatible_version=str(params["min_compat"]),
                deadline_utc=str(params["deadline"]),
                title_ar=str(params["title_ar"]),
                title_en=str(params["title_en"]),
                features_ar=str(params["features_ar"]),
                features_en=str(params["features_en"]),
                fixes_ar=str(params["fixes_ar"]),
                fixes_en=str(params["fixes_en"]),
                support_url=self.support_url,
                support_contact=self.support_contact,
            )
            self._log(f"✔ تم توحيد رقم الإصدار {version} في جميع الملفات وملف .github/release-manifest.json", "ok")

            changed_files = list(self.local_state.get("changed_files", []))
            rust_changed = any(f.replace("\\", "/").startswith("src-tauri/") for f in changed_files)
            if params["sync_locks"] and (rust_changed or True):
                cargo = shutil.which("cargo")
                if cargo:
                    self._set_status("2.5/6 مزامنة Cargo.lock وفحص Rust...", 26)
                    self._log("▶ تشغيل cargo check --offline لمزامنة Cargo.lock...", "step")
                    rc, out = run_cmd(
                        [cargo, "check", "--manifest-path", "src-tauri/Cargo.toml", "--offline"],
                        cwd=self.repo_dir,
                        timeout=300,
                    )
                    if rc != 0:
                        raise RuntimeError(f"فشل cargo check:\n{out[-1500:]}")
                    self._log("✔ تم فحص Rust ومزامنة Cargo.lock بنجاح.", "ok")

            if params["run_gates"]:
                npm = npm_executable()
                checks: list[tuple[str, list[str], int]] = [
                    ("فحص مطابقة الإصدار", ["node", "scripts/release-tools.mjs", "--check-version", version], 60),
                    ("فحص الترجمة (i18n)", [npm, "run", "check:i18n"], 60),
                    ("فحص الكود (lint)", [npm, "run", "lint"], 120),
                    ("فحص الأنواع (typecheck)", [npm, "run", "typecheck"], 120),
                    ("الاختبارات الشاملة (test)", [npm, "test"], 180),
                    ("بناء الواجهة (build)", [npm, "run", "build"], 180),
                    ("فحص أمان Supabase", [npm, "run", "verify:supabase:security"], 60),
                    ("فحص أدوات الإصدار", [npm, "run", "release:verify"], 60),
                ]
                base_pct = 30
                step_span = 40 / len(checks)
                for idx, (label, cmd, t_out) in enumerate(checks):
                    self._set_status(f"3/6 {label}...", int(base_pct + idx * step_span))
                    self._log(f"▶ {label}...", "step")
                    rc, out = run_cmd(cmd, cwd=self.repo_dir, timeout=t_out)
                    if rc != 0:
                        raise RuntimeError(f"فشل {label}:\n{out[-2000:]}")
                    self._log(f"✔ نجح {label}", "ok")

            self._set_status("4/6 تجهيز الالتزام والوسم وفحص الأمان...", 74)
            rc_add, out_add = run_cmd(build_git_cmd(["add", "-A"]), cwd=self.repo_dir, timeout=60)
            if rc_add != 0:
                raise RuntimeError(f"فشل git add -A:\n{out_add}")

            rc_cached, out_cached = run_cmd(
                build_git_cmd(["diff", "--cached", "--name-only"]), cwd=self.repo_dir, timeout=30
            )
            if rc_cached != 0:
                raise RuntimeError(f"فشل فحص الملفات المجهزة:\n{out_cached}")
            staged_files = [line.strip() for line in out_cached.splitlines() if line.strip()]
            bad_staged = find_forbidden_paths(staged_files)
            if bad_staged:
                run_cmd(build_git_cmd(["reset"]), cwd=self.repo_dir, timeout=30)
                raise RuntimeError(f"تم منع الالتزام لوجود ملفات حساسة: {', '.join(bad_staged)}")

            commit_msg = f"feat(release): {tag} {str(params['title_en'])[:72]}"
            rc_ci, out_ci = run_cmd(build_git_cmd(["commit", "-m", commit_msg]), cwd=self.repo_dir, timeout=60)
            if rc_ci != 0:
                raise RuntimeError(f"فشل git commit:\n{out_ci}")
            committed = True

            rc_tag, out_tag = run_cmd(
                build_git_cmd(["tag", "-a", tag, "-m", f"Fatora ERP {tag}"]), cwd=self.repo_dir, timeout=30
            )
            if rc_tag != 0:
                raise RuntimeError(f"فشل إنشاء الوسم {tag}:\n{out_tag}")

            self._set_status("5/6 رفع التحديث والوسم إلى GitHub...", 84)
            self._log(f"▶ جاري رفع main والوسم {tag} إلى GitHub...", "step")
            rc_pm, out_pm = run_cmd(build_git_cmd(["push", "origin", "main"], remote=True), cwd=self.repo_dir, timeout=120)
            if rc_pm != 0:
                raise RuntimeError(f"فشل رفع الفرع main:\n{out_pm}")
            rc_pt, out_pt = run_cmd(build_git_cmd(["push", "origin", tag], remote=True), cwd=self.repo_dir, timeout=120)
            if rc_pt != 0:
                raise RuntimeError(f"فشل رفع الوسم {tag}:\n{out_pt}")

            self._log(
                f"✔ تم الرفع! بدأ GitHub Actions الآن بناء وتوقيع مثبّت ويندوز للنسخة {tag}.",
                "ok",
            )

            if not params["monitor_live"]:
                self._set_status("تم الرفع وتشغيل البناء السحابي بنجاح!", 100)
                self.log_queue.put(
                    (
                        "done",
                        f"1|تم رفع {tag} إلى GitHub بنجاح!\n"
                        "سيبدأ المثبّت بالبناء والوصول لقناة العملاء خلال ~6-10 دقائق.\n"
                        f"صفحة المتابعة: {ACTIONS_WORKFLOW_URL}",
                    )
                )
                return

            self._set_status(f"6/6 انتظار إتاحة {tag} على قناة {channel}...", 90)
            self._log("⏳ متابعة قناة العملاء كل 15 ثانية حتى يظهر الإصدار الجديد...", "step")
            deadline_ts = time.time() + 25 * 60
            attempt = 0
            while time.time() < deadline_ts:
                if self.stop_monitor.is_set():
                    self._set_status("تم الرفع (توقفت المتابعة الحية يدويًا).", 95)
                    self.log_queue.put(
                        (
                            "done",
                            f"1|تم رفع {tag} وبدأ البناء على GitHub بنجاح، وأُوقفت المتابعة الحية بطلبك.\n"
                            f"تابع الحالة من: {ACTIONS_WORKFLOW_URL}",
                        )
                    )
                    return

                attempt += 1
                ok_live, payload = fetch_live_latest(channel=channel)
                if ok_live and isinstance(payload, dict):
                    live_ver = str(payload.get("version", ""))
                    if live_ver and compare_semver(live_ver, version) >= 0:
                        self._set_status(f"🎉 الإصدار {tag} متاح الآن للعملاء!", 100)
                        self._log(f"🎉 وصل التحديث {tag} بنجاح إلى latest.json على قناة {channel}!", "ok")
                        self.log_queue.put(
                            (
                                "done",
                                f"1|تم النشر بالكامل! الإصدار {tag} متاح الآن على قناة {channel} "
                                "وسيظهر تلقائيًا في تطبيقات العملاء عند التحقق من التحديثات.",
                            )
                        )
                        return

                if attempt % 4 == 1:
                    live_s = payload.get("version", "?") if isinstance(payload, dict) else str(payload)
                    self._log(f"⏳ لا يزال البناء جاريًا على GitHub Actions (النسخة المتاحة حاليًا: v{live_s})...", "info")

                for _ in range(15):
                    if self.stop_monitor.is_set():
                        break
                    time.sleep(1)

            self._set_status("انتهت مهلة المتابعة الحية — راجع GitHub Actions.", 95)
            self.log_queue.put(
                (
                    "done",
                    f"1|تم رفع {tag} بنجاح، لكن انتهت مهلة الانتظار (25 دقيقة). يرجى التحقق من حالة البناء في GitHub Actions.",
                )
            )
        except Exception as err:  # noqa: BLE001
            if not committed:
                try:
                    restore_snapshot(snap)
                    self._log("↩ تم التراجع التلقائي عن تعديلات رقم الإصدار للحفاظ على نظافة مشروعك.", "warn")
                except Exception as r_err:  # noqa: BLE001
                    self._log(f"⚠ تعذر استرجاع الملفات بعد الفشل: {r_err}", "warn")
            self._log(f"❌ خطأ: {err}", "err")
            self._set_status("توقف النشر بسبب خطأ.", 0)
            self.log_queue.put(("done", f"0|{err}"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Fatora ERP One-Click Release Publisher")
    parser.add_argument("--self-test", action="store_true", help="Run headless self-tests and exit")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    if not HAS_TK:
        print("Tkinter غير متوفر في هذه النسخة من Python.", file=sys.stderr)
        return 1

    repo_dir = Path(__file__).resolve().parent.parent
    root = tk.Tk()
    ico = repo_dir / "src-tauri" / "icons" / "icon.ico"
    if ico.exists():
        try:
            root.iconbitmap(default=str(ico))
        except tk.TclError:
            pass
    ReleasePublisherApp(root, repo_dir)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
