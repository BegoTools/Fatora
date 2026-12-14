// Local T27 integration. Real migration and Edge handler, simulated Auth and Storage.
const { PGlite } = require('@electric-sql/pglite');
const fs = require('fs'),
  assert = require('node:assert/strict');
(async () => {
  const db = new PGlite();
  await db.exec(`create schema storage; create schema private; create role anon;create role authenticated;create role service_role;
create table storage.buckets(id text,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
create table public.team_members(id uuid,team_id uuid,user_id uuid,role text,status text);
create table public.teams(id uuid,owner_id uuid);
create table public.team_data(team_id uuid,state_json jsonb);
create function private.has_module_permission(uuid,text,text,text) returns boolean language sql as $$select $2='cashier'$$;`);
  await db.exec(fs.readFileSync('supabase/migrations/20261214034406_invoice_pdf_shares.sql', 'utf8'));
  const team = crypto.randomUUID(),
    actor = crypto.randomUUID(),
    other = crypto.randomUUID(),
    cashier = crypto.randomUUID();

  const base = 'https://example.invalid';
  const url = base + '/functions/v1/invoice-pdf/' + crypto.randomUUID().replaceAll('-', '').repeat(2);
  const bytes = Buffer.from('%PDF-1.4 synthetic test');
  const digest = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const doc = {
    id: 'sale',
    invoiceNumber: '001',
    lifecycleStatus: 'posted',
    pdfShare: { version: 1, url, number: '001', sha256: digest },
  };
  const state = { invoiceDesign: { sharePostedSales: true }, salesInvoices: [doc] };
  await db.query('insert into teams values($1,$2)', [team, actor]);
  await db.query(
    "insert into team_members values(gen_random_uuid(),$1,$2,'owner','active'),(gen_random_uuid(),$1,$3,'cashier','active')",
    [team, actor, cashier],
  );

  const storage = new Map();
  let interrupted = true;
  const fake = {
    storage: {
      from: () => ({
        upload: async (path, file, opts) => {
          assert.equal(opts.upsert, false);
          if (!storage.has(path)) storage.set(path, new Blob([file]));
          return {};
        },
        download: async (path) => {
          if (interrupted) {
            interrupted = false;
            return { data: null };
          }
          return { data: storage.get(path) };
        },
      }),
    },
    auth: { getUser: async (id) => ({ data: { user: { id } } }) },
    rpc: async (name, args) => {
      assert.equal(name, 'invoice_pdf_access');
      const result = await db.query(
        'select public.invoice_pdf_access($1,$2,$3,$4,$5,$6,$7,$8) as value',
        Object.values(args),
      );
      return { data: result.rows[0].value };
    },
  };
  const ts = require('typescript');
  const source = fs.readFileSync('supabase/functions/invoice-pdf/index.ts', 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  let handle;
  const deno = {
    env: { get: () => base },
    serve: (callback) => {
      handle = callback;
    },
  };
  new Function('Deno', 'require', 'exports', outputText)(deno, () => ({ createClient: () => fake }), {});
  function send(method, user, body, address = url) {
    const headers = user
      ? {
          Authorization: 'Bearer ' + user,
          'x-sale': 'sale',
          'x-team': team,
          'Content-Length': String(body.length),
        }
      : {};
    return handle(new Request(address, { method, body, headers }));
  }
  assert.equal((await send('GET')).status, 404);
  assert.equal((await send('POST', cashier, bytes)).status, 403);
  await db.query('insert into team_data values($1,$2)', [team, state]);
  assert.equal((await send('POST', other, bytes)).status, 403);
  assert.equal((await send('POST', cashier, Buffer.from('%PDF-wrong'))).status, 403);
  assert.equal((await send('POST', cashier, bytes)).status, 409);
  assert.equal((await send('GET')).status, 404);
  assert.equal(await (await send('POST', cashier, bytes)).text(), digest);
  assert.equal(await (await send('POST', cashier, bytes)).text(), digest);
  assert.equal(storage.size, 1);
  assert.equal((await send('HEAD')).headers.get('x-sha256'), digest);
  assert.deepEqual(Buffer.from(await (await send('GET')).arrayBuffer()), bytes);
  doc.invoiceNumber = '002';
  await db.query('update team_data set state_json=$1', [state]);
  assert.match(await (await send('GET')).text(), /Number corrected/);
  doc.lifecycleStatus = 'reversed';
  await db.query('update team_data set state_json=$1', [state]);
  assert.match(await (await send('GET')).text(), /Invoice reversed/);
  assert.deepEqual(Buffer.from(await (await send('GET', null, null, url + '?original=1')).arrayBuffer()), bytes);
  assert.equal((await send('DELETE', cashier, 'test')).status, 403);
  assert.equal((await send('DELETE', actor, 'test')).status, 200);
  assert.equal((await send('GET')).status, 410);
  await db.close();
  console.log('T27 integration passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
