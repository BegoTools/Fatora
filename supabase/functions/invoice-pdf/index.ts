import { createClient } from 'npm:@supabase/supabase-js@2';

const base = Deno.env.get('SUPABASE_URL')!;
const client = createClient(base, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const bucket = client.storage.from('invoice-pdfs');
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-team, x-sale',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'x-sha256',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const unavailable = 'الملف غير متاح حاليًا. حاول مرة أخرى بعد المزامنة.\nFile unavailable. Retry after sync.';
async function hash(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async req => {
  const reply = (status: number, text = unavailable, extra = {}) =>
    new Response(req.method === 'HEAD' ? null : text, { status, headers: { ...headers, ...extra } });
  if (req.method === 'OPTIONS') return reply(200, '');
  try {
    const url = new URL(req.url);
    const token = url.pathname.split('/').pop()!;
    if (!/^[a-f0-9]{64}$/.test(token)) return reply(404);
    const publicUrl = base + '/functions/v1/invoice-pdf/' + token;
    const tokenHash = await hash(new TextEncoder().encode(token).buffer);
    let actor: string | null = null;
    let digest: string | null = null;
    let reason: string | null = null;
    const access = async (action: string) => {
      const { data, error } = await client.rpc('invoice_pdf_access', {
        p_hash: tokenHash, p_url: publicUrl, p_action: action, p_actor: actor,
        p_team: actor ? req.headers.get('x-team') : null,
        p_sale: actor ? decodeURIComponent(req.headers.get('x-sale') || '') : null,
        p_digest: digest, p_reason: reason,
      });
      if (error) throw Error('Access check failed');
      return data;
    };
    const path = tokenHash + '.pdf';
    const readVerified = async (expected: string) => {
      const { data } = await bucket.download(path);
      if (!data || await hash(await data.arrayBuffer()) !== expected) return null;
      return data;
    };
    if (req.method === 'GET' || req.method === 'HEAD') {
      const row = await access('read');
      if (!row) return reply(404);
      if (row.revoked) return reply(410);
      const meta = { 'x-sha256': row.digest };
      if (req.method === 'HEAD') return reply(200, '', meta);
      if ((row.reversed || row.corrected) && url.searchParams.get('original') !== '1') {
        const note = row.reversed ? 'تم عكس الفاتورة · Invoice reversed' : 'تم تصحيح الرقم · Number corrected';
        return reply(200, note + '\nنسخة الإصدار الأصلية · Original PDF\n' + publicUrl + '?original=1');
      }
      const pdf = await readVerified(row.digest);
      if (!pdf) return reply(503);
      return new Response(pdf, { headers: { ...headers, ...meta, 'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="invoice.pdf"' } });
    }
    if (!['POST','DELETE'].includes(req.method)) return reply(405);
    const jwt = req.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if (!jwt) return reply(401);
    const { data: { user } } = await client.auth.getUser(jwt);
    if (!user) return reply(401);
    actor = user.id;
    const length = Number(req.headers.get('Content-Length'));
    if (!length || length > 20971520) return reply(413);
    if (req.method === 'DELETE') {
      if (length > 2048) return reply(413);
      reason = await req.text();
      return (await access('revoke'))?.revoked ? reply(200, 'disabled') : reply(403);
    }
    const file = await req.arrayBuffer();
    if (file.byteLength !== length || new TextDecoder().decode(file.slice(0,5)) !== '%PDF-') return reply(400);
    digest = await hash(file);
    if (!(await access('reserve'))) return reply(403);
    // A retry after an interrupted response may find the object already written.
    await bucket.upload(path, file, { contentType: 'application/pdf', upsert: false });
    if (!await readVerified(digest)) return reply(409);
    if (!await access('publish')) return reply(403);
    return reply(200, digest);
  } catch {
    return reply(503);
  }
});
