import assert from 'node:assert/strict'
import { test } from 'node:test'
import { module } from './ask.js'

/** As much of the SDK as is asked for here. */
function made() {
  const told = []
  const stops = []
  const db = {
    create: async (fields) => (told.push(['create', fields]), 'id1'),
    query: async (q) => (told.push(['query', q]), [{ id: 'id1', fields: { title: 'Milk' } }]),
    document: async () => undefined,
    delete: async () => { throw new Error('no such document') },
    edit: async (id, change, since) => { const e = { set: (...a) => told.push(['set', ...a]), append: (...a) => told.push(['append', ...a]) }; change(e); told.push(['since', since]) },
    onChange: (run) => { stops.push(run); return () => stops.splice(stops.indexOf(run), 1) },
  }
  const tenant = { sync: async (dbs) => {
      told.push(['sync', dbs])
      if (dbs[0] === 'gone') { here = false; throw new Error('an administrator had the tenant deleted from this device') }
      return { received: 1, sent: 2, more: 3 }
    },
    invite: async ({ person }) => `link for ${person}`,
    readRequest: async (text) => ({ id: text, name: 'Anna/Acme', device: 'Phone', code: '1234', isProven: false, isOwnName: true, problems: [] }),
    decideRequest: async ({ id }, accept) => told.push(['decide', id, accept]),
    addOwnDevice: async (text) => told.push(['add', text]),
    ownDevices: async () => [{ id: 'd1', label: 'Phone', code: '1234', more: 1 }],
    databases: async () => [{ name: 'list', unsent: 2n }],
    deleteDatabase: async (name, how) => told.push(['delete', name, how]),
    deleteFromDevice: async (how) => told.push(['delete all', how]), isAdmin: true, label: async () => 'List', server: async () => undefined, database: () => db, close: () => told.push(['closed']), onServerChange: (run) => { stops.push(run); return () => stops.splice(stops.indexOf(run), 1) } }
  let here = false
  let waiting
  const Tenant = {
    exists: async () => here,
    waitingCode: async () => waiting && '1234',
    waitingRequest: async () => waiting,
    requestToJoin: async (at, who) => { told.push(['request', at, who]); return (waiting = 'mdb://join-request/x') },
    enter: async (at, how) => { told.push(['enter', at, how]); waiting = undefined; here = true; return tenant },
    create: async (at, who) => (told.push(['tenant', at, who]), (here = true), tenant) }
  const m = module({ sdk: { Tenant }, place: (name) => `/docs/${name}`, keychain: async () => 'made up' })
  const ask = async (m1, more = {}) => JSON.parse(await m.ask({ m: m1, tenant: 't', ...more }))
  return { m, ask, told, stops }
}

test('answers have the format of mdb-c', async () => {
  const { ask, told } = made()
  assert.equal((await ask('state')).ok.stage, 'new')
  assert.deepEqual(await ask('query', { db: 'list', query: {} }), { error: 'this tenant is not open' })
  assert.deepEqual((await ask('create', { label: 'List', name: 'Anna/Acme', password: null })).ok, { stage: 'open', code: '', request: '', label: 'List', admin: true, server: '' })
  assert.deepEqual(told[0], ['tenant', '/docs/t', { label: 'List', name: 'Anna/Acme', password: 'made up' }])
  assert.match((await ask('open', { password: null })).error, /already open/)
  assert.deepEqual(await ask('create_doc', { db: 'list', fields: { title: 'Milk' } }), { ok: 'id1' })
  assert.deepEqual(await ask('query', { db: 'list', query: { text: { query: 'milk' }, limit: 1 } }), { ok: { rows: [{ docId: 'id1', fields: { title: 'Milk' } }] } })
  assert.deepEqual(told.at(-1), ['query', { limit: 1, text: 'milk' }])
  assert.deepEqual(await ask('doc', { db: 'list', id: 'x' }), { ok: null })
  assert.deepEqual(await ask('delete_doc', { db: 'list', id: 'x' }), { error: 'no such document' })
  assert.match((await ask('constructor')).error, /there is no/)
  assert.deepEqual(await ask('close'), { ok: {} })
})

test('steps go to the edits of the SDK', async () => {
  const { ask, told } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  const steps = [{ do: 'set', field: ['a', 0], value: 1 }, { do: 'insert', field: ['tags'], values: ['x'] }]
  assert.deepEqual(await ask('edit_doc', { db: 'list', id: 'x', steps, since: 'v1' }), { ok: {} })
  assert.deepEqual(told.slice(1), [['set', ['a', 0], 1], ['append', ['tags'], 'x'], ['since', { version: 'v1' }]])
  assert.match((await ask('edit_doc', { db: 'list', id: 'x', steps: [{ do: 'toString', field: ['a'] }], since: '' })).error, /no step/)
})

test('listeners hear changes and problems, and end', async () => {
  const { m, ask, stops } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  const heard = []
  const one = m.addListener('changes', () => heard.push('db'), 't', 'list')
  m.addListener('changes', () => heard.push('server'), 't')
  m.addListener('problems', (why) => heard.push(why))
  stops[0]()
  m.wake()
  await m.tell({ m: 'delete_doc', tenant: 't', db: 'list', id: 'x' })
  assert.deepEqual(heard, ['db', 'server', 'no such document'])
  one.remove()
  assert.equal(stops.length, 1)
  m.stop()
  assert.equal(stops.length, 0)
})

test('a device joins without a link, and others are let in', async () => {
  const { ask, told } = made()
  const waiting = (await ask('request_to_join', { name: 'Anna/Acme', device: 'Phone', password: null })).ok
  assert.deepEqual([waiting.stage, waiting.code, waiting.request], ['waiting', '1234', 'mdb://join-request/x'])
  assert.equal((await ask('enter', { password: null, server: 'https://db.example.com' })).ok.stage, 'open')
  assert.deepEqual(told.at(-1), ['enter', '/docs/t', { password: 'made up', server: 'https://db.example.com' }])
  assert.deepEqual((await ask('read_request', { request: 'mdb://x' })).ok, { id: 'mdb://x', name: 'Anna/Acme', device: 'Phone', code: '1234', proven: false, own_name: true, problems: [] })
  assert.deepEqual(await ask('decide', { id: 'mdb://x', accept: true }), { ok: {} })
  assert.deepEqual(await ask('add_own_device', { request: 'mdb://x' }), { ok: {} })
  assert.deepEqual((await ask('own_devices')).ok, [{ id: 'd1', label: 'Phone', code: '1234' }])
  assert.equal((await ask('invite', { person: 'Ben/Acme' })).ok, 'link for Ben/Acme')
})

test('what is on this device is listed and deleted', async () => {
  const { ask, told } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  assert.deepEqual(await ask('databases'), { ok: [{ name: 'list', unsent: 2 }] })
  assert.deepEqual(await ask('delete_database', { name: 'list', unsent_too: true }), { ok: {} })
  assert.deepEqual(told.at(-1), ['delete', 'list', { unsentToo: true }])
  assert.deepEqual(await ask('sync', { dbs: ['list'] }), { ok: { received: 1, sent: 2 } })
  // An administrator asked for it.
  assert.match((await ask('sync', { dbs: ['gone'] })).error, /administrator/)
  assert.equal((await ask('state')).ok.stage, 'new')
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  assert.deepEqual(await ask('delete_from_device', { anyway: true }), { ok: {} })
  assert.match((await ask('databases')).error, /not open/)
})
