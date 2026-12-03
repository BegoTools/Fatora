#!/usr/bin/env node
// ============================================================
// Fatora ERP - مولّد مفاتيح الترخيص (License Key Generator CLI)
// ------------------------------------------------------------
// يدعم التفعيل لجهاز واحد أو لفريق كامل، وبمدة محددة أو مدى الحياة.
// الاستخدام:
//   node scripts/generate-license.mjs <deviceOrTeamId> <customerName> [expiryYYYY-MM-DD | lifetime] [--scope team]
// ============================================================

import { webcrypto } from 'node:crypto';

const LICENSE_SIGNING_SECRET = 'fatora_erp_license_signing_v1';
const LIFETIME_COMPAT_EXPIRY = '2099-12-31T23:59:59.000Z';

async function signLicense(message) {
  const enc = new TextEncoder().encode(LICENSE_SIGNING_SECRET);
  const key = await webcrypto.subtle.importKey('raw', enc, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await webcrypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64(str) {
  return Buffer.from(str, 'utf8').toString('base64');
}

async function main() {
  const rawArgs = process.argv.slice(2);
  let scope = 'device';
  const positional = [];

  for (let i = 0; i < rawArgs.length; i += 1) {
    if (rawArgs[i] === '--scope' && rawArgs[i + 1]) {
      scope = rawArgs[i + 1] === 'team' ? 'team' : 'device';
      i += 1;
    } else if (rawArgs[i] === '--team') {
      scope = 'team';
    } else {
      positional.push(rawArgs[i]);
    }
  }

  const [targetId, customerName, expiryArg] = positional;

  if (!targetId || !customerName) {
    console.error('الاستخدام: node scripts/generate-license.mjs <deviceOrTeamId> <customerName> [expiryYYYY-MM-DD | lifetime] [--scope team]');
    process.exit(1);
  }

  const isLifetime = !expiryArg || expiryArg.toLowerCase() === 'lifetime';
  let expiryAt = LIFETIME_COMPAT_EXPIRY;
  if (!isLifetime) {
    expiryAt = new Date(`${expiryArg}T23:59:59Z`).toISOString();
    if (Number.isNaN(new Date(expiryAt).getTime())) {
      console.error('تاريخ انتهاء غير صالح. استخدم صيغة YYYY-MM-DD أو lifetime');
      process.exit(1);
    }
  }

  const payload = {
    type: 'license',
    scope,
    ...(scope === 'team' ? { teamId: targetId } : { device: targetId }),
    customerName,
    issuedAt: new Date().toISOString(),
    lifetime: isLifetime,
    expiryAt,
  };

  const payloadStr = JSON.stringify(payload);
  const b64 = toBase64(payloadStr);
  const sig = await signLicense(payloadStr);
  const licenseKey = `${b64}.${sig}`;

  console.log('========================================');
  console.log('  Fatora ERP — مفتاح الترخيص');
  console.log('========================================');
  console.log(`العميل:    ${customerName}`);
  console.log(`النطاق:    ${scope === 'team' ? 'الفريق بالكامل' : 'جهاز محدد'}`);
  console.log(`المعرّف:   ${targetId}`);
  console.log(`الصلاحية:  ${isLifetime ? 'مدى الحياة' : expiryAt}`);
  console.log('----------------------------------------');
  console.log(licenseKey);
  console.log('========================================');
}

main().catch((err) => {
  console.error('خطأ:', err);
  process.exit(1);
});
