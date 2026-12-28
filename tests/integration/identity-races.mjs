import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

// Hold an uncommitted change. Require the runtime's exact query to be waiting on this connection.
async function race(env, update, routine, perform) {
  const session = spawn('sh', ['infrastructure/compose/s2.sh', 'exec', '-T', '-u', 'postgres', 'db',
    'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', 'identity'], { env, timeout: 8000, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: session.stdout })[Symbol.asyncIterator]()
  async function read(statement) {
    session.stdin.write(statement + ';\n')
    const line = await lines.next()
    assert.ok(!line.done, 'Database barrier ended early')
    return line.value
  }
  try {
    assert.equal(await read(`BEGIN; ${update}; SELECT 'held'`), 'held')
    if (!routine) {
      await perform()
      assert.equal(await read("COMMIT; SELECT 'released'"), 'released')
      return
    }
    const result = perform().then(value => ({ value }), error => ({ error }))
    const start = performance.now()
    while (await read(`SELECT EXISTS(SELECT FROM pg_stat_activity
      WHERE application_name = 'identity' AND query LIKE '%auth.${routine}(%'
      AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))`) !== 't') {
      assert.ok(performance.now() - start < 1500, 'Missing blocked ' + routine)
      await read("SELECT pg_stat_clear_snapshot(), 'refresh'")
    }
    assert.equal(await read("COMMIT; SELECT 'released'"), 'released')
    const outcome = await result
    if (outcome.error) throw outcome.error
    return outcome.value
  } finally {
    session.stdin.end()
    await once(session, 'close')
  }
}

export async function races({ env, sql, credentials, signup, login, call, current, callers, grant }) {
  const buyer = credentials()
  await signup(buyer)
  const token = await login(buyer)
  const { subject } = await current(token)
  assert.match(subject, /^[a-f0-9-]{36}$/)
  const where = `subject = '${subject}'`
  const active = where + ' AND revoked_at IS NULL'
  const count = () => sql(`SELECT count(*) FROM auth.sessions WHERE ${where}`)
  sql(`CREATE TABLE touches (pid integer);
    CREATE FUNCTION observe() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
       BEGIN INSERT INTO public.touches VALUES (pg_backend_pid()); RETURN NEW; END $$;
    CREATE TRIGGER observe AFTER UPDATE OF last_seen_at ON auth.sessions
      FOR EACH ROW WHEN (NEW.last_seen_at > OLD.last_seen_at) EXECUTE FUNCTION observe()`)
  callers('identity', token)
  assert.equal(sql('SELECT count(*) FROM touches'), '0')
  const age = () => sql(`UPDATE auth.sessions SET last_seen_at = clock_timestamp() - interval '61 seconds'
    WHERE ${active}`)
  age()
  await race(env, `DO $$ BEGIN PERFORM 1 FROM auth.users WHERE ${where} FOR UPDATE; END $$`,
    null, () => callers('identity', token))
  assert.equal(sql('SELECT count(*) FROM touches'), '1')
  age()
  await race(env, `UPDATE auth.sessions SET revoked_at = clock_timestamp() WHERE ${active}`,
    'inspect', () => current(token, 401))
  assert.equal(sql('SELECT count(*) FROM touches'), '1')

  for (const set of ["status = 'DISABLED'", 'credential_version = credential_version + 1']) {
    const before = count()
    await race(env, `UPDATE auth.users SET ${set} WHERE ${where}`,
      'issue', () => call('POST', '/v1/sessions', 401, buyer))
    assert.equal(count(), before)
    sql(`UPDATE auth.users SET status = 'ACTIVE' WHERE ${where}`)
  }
  for (const expired of ["last_seen_at = clock_timestamp() - interval '30 minutes'", 'absolute_end = clock_timestamp()']) {
    const expiredToken = await login(buyer)
    sql(`UPDATE auth.sessions SET ${expired} WHERE ${active}`)
    await current(expiredToken, 401)
  }
  await call('POST', '/v1/sessions', 429, buyer)
  console.log('PASS coalesced activity, revocation during touch, disable and credential races, both expiries, account limit')

  const staff = credentials()
  await signup(staff)
  const original = await login(staff)
  const id = (await current(original)).subject
  grant(id, 'inventory.write', 'grant')
  await current(original, 401)
  const privileged = await login(staff)
  assert.deepEqual((await current(privileged)).permissions, ['inventory.write'])
  grant(id, 'inventory.write', 'revoke')
  await current(privileged, 401)
  assert.equal(sql("SELECT count(*) FROM auth.grant_audit WHERE operator_name = 'identity_operator' AND decision = 'changed'"), '2')
  assert.equal(sql(`SELECT has_function_privilege('identity','auth.change_grant(uuid,text,text)','EXECUTE')
      OR has_table_privilege('identity','auth.grants','INSERT')
      OR has_table_privilege('identity_operator','auth.users','SELECT')
      OR has_database_privilege('identity_operator','catalog','CONNECT')`), 'f')
  console.log('PASS restricted grants, audit and immediate revocation')
}
