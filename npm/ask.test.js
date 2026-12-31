import assert from 'node:assert/strict'
import { test } from 'node:test'
import { module } from './ask.js'

/** As much of the SDK as is asked for here. */
function made() {
  const told = []
  const stops = []
  const db = {
    live: (key) => ({ onMessage: (run) => { told.push(['live', key]); stops.push(run); return () => stops.splice(stops.indexOf(run), 1) } }),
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
    invite: async ({ person, days }) => `link for ${person}, ${days} days`,
    readRequest: async (text) => ({ id: text, name: 'Anna/Acme', device: 'Phone', code: '1234', isProven: false, isOwnName: true, problems: [] }),
    decideRequest: async ({ id }, accept) => told.push(['decide', id, accept]),
    addOwnDevice: async (text) => told.push(['add', text]),
    ownDevices: async () => [{ id: 'd1', label: 'Phone', code: '1234', more: 1 }],
    id: 'tenant-1',
    // As the SDK has it: JSON in, JSON out.
    core: {
      manage: async (what) => (told.push(['manage', JSON.parse(what)]), '{"devices":1}'),
      documents: async (db, what) => (told.push(['documents', db, JSON.parse(what)]), 'null'),
      changesSince: async (...a) => (told.push(['changes', ...a]), '{"docs":[],"next":"7","more":false}'),
      draftChanges: async (...a) => (told.push(['draft changes', ...a]), '[]'),
      draftDiff: async () => '{"kind":"changed","fields":[]}',
      commitDraft: async (...a) => (told.push(['commit', ...a]), '{"databases":[],"finished":true}'),
      discardDraft: async (...a) => told.push(['discard', ...a]),
    },
    createDraft: async (label) => ({ id: 'draft1', label, created: new Date(5), tenant }),
    drafts: async () => [{ id: 'draft1', label: undefined, created: new Date(5), tenant }],
    changePassword: async (how) => told.push(['password', how]),
    adminKey: { askAndWait: async (...a) => (told.push(['wait', ...a]), { access: 'open', openUntil: new Date(7), devices: ['Phone'] }) },
    cancelSync: async () => told.push(['cancel']),
    startDirect: async (how) => told.push(['start', how]),
    stopDirect: async () => told.push(['stop']),
    isDirect: true,
    devices: async () => [{ id: 'd2', name: 'cn=Anna/o=Acme', label: 'Tablet', isMine: true, isNearby: false, more: 1 }],
    syncWith: async (device, dbs) => (told.push(['with', device.id, dbs]), { received: 0, sent: 0 }),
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
    recover: async (at, how) => { told.push(['recover', at, how]); here = true; return tenant },
    enter: async (at, how) => { told.push(['enter', at, how]); waiting = undefined; here = true; return tenant },
    create: async (at, who) => (told.push(['tenant', at, who]), (here = true), tenant) }
  const Guests = {
    read: async (link) => ({ kind: 'read', needsPin: true, link }),
    open: async (link, { pin }) => {
      if (pin !== '1234') throw Object.assign(new Error('that is not the PIN'), { name: 'GuestRefused', kind: 'linkRefused', isLocked: false, attemptsLeft: 4 })
      return { fields: { title: 'Offer' }, files: [{ name: 'a.txt', data: Uint8Array.of(1, 2, 255) }] }
    },
    send: async (link, what) => (told.push(['send', link, what]), 'answer1'),
  }
  const m = module({ sdk: { Tenant, Guests }, place: (name) => `/docs/${name}`, keychain: async () => 'made up' })
  const ask = async (m1, more = {}) => JSON.parse(await m.ask({ m: m1, tenant: 't', ...more }))
  // Without an answer.
  const order = (m1, more) => ask(m1, { done: true, ...more })
  return { m, ask, order, told, stops }
}

test('answers have the format of mdb-c', async () => {
  const { ask, order, told } = made()
  assert.equal((await ask('state')).ok.stage, 'new')
  assert.deepEqual(await ask('query', { db: 'list', query: {} }), { error: 'this tenant is not open' })
  assert.deepEqual((await ask('create', { label: 'List', name: 'Anna/Acme', password: null })).ok, { stage: 'open', code: '', request: '', label: 'List', id: 'tenant-1', isAdmin: true, server: '' })
  assert.deepEqual(told[0], ['tenant', '/docs/t', { label: 'List', name: 'Anna/Acme', password: 'made up' }])
  assert.match((await ask('open', { password: null })).error, /already open/)
  assert.deepEqual(await ask('create_doc', { db: 'list', fields: { title: 'Milk' } }), { ok: 'id1' })
  assert.deepEqual(await ask('query', { db: 'list', query: { text: { query: 'milk' }, limit: 1 } }), { ok: { rows: [{ docId: 'id1', fields: { title: 'Milk' } }] } })
  assert.deepEqual(told.at(-1), ['query', { limit: 1, text: 'milk' }])
  assert.deepEqual(await ask('doc', { db: 'list', id: 'x' }), { ok: null })
  assert.deepEqual(await ask('delete_doc', { db: 'list', id: 'x' }), { error: 'no such document' })
  assert.match((await ask('constructor')).error, /there is no/)
  assert.deepEqual(await order('close'), { ok: {} })
})

test('steps go to the edits of the SDK', async () => {
  const { ask, order, told } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  const steps = [{ do: 'set', field: ['a', 0], value: 1 }, { do: 'insert', field: ['tags'], values: ['x'] }]
  assert.deepEqual(await order('edit_doc', { db: 'list', id: 'x', steps, since: 'v1' }), { ok: {} })
  assert.deepEqual(told.slice(1), [['set', ['a', 0], 1], ['append', ['tags'], 'x'], ['since', { version: 'v1' }]])
  assert.match((await ask('edit_doc', { db: 'list', id: 'x', steps: [{ do: 'toString', field: ['a'] }], since: '' })).error, /no step/)
})

test('listeners hear changes and problems, and end', async () => {
  const { m, ask, order, stops } = made()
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

test('messages that nobody keeps are heard, and somebody else opens the key', async () => {
  const { m, ask, order, told, stops } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  const heard = []
  const one = m.addListener('live', (body) => heard.push(JSON.parse(body)), 't', 'list', null)
  assert.deepEqual(told.at(-1), ['live', undefined])
  stops[0]({ from: 'cn=Ben/o=Acme', kind: 'typing', data: { room: 'lobby' }, date: new Date(5) })
  m.wake()
  assert.deepEqual(heard, [{ from: 'cn=Ben/o=Acme', kind: 'typing', data: { room: 'lobby' }, at: 5 }])
  one.remove()
  assert.equal(stops.length, 0)
  const request = { do: 'sendLive', kind: 'typing', data: null, key: null }
  assert.deepEqual(await order('documents', { db: 'list', request }), { ok: {} })
  assert.deepEqual(told.at(-1), ['documents', 'list', request])
  assert.deepEqual((await ask('ask_for_admin_key_and_wait', { reason: 'Let Ben in', seconds: 60 })).ok, { access: 'open', until: 7, devices: ['Phone'] })
  assert.deepEqual(told.at(-1), ['wait', 'Let Ben in', { timeout: 60000 }])
})

test('a device joins without a link, and others are let in', async () => {
  const { ask, order, told } = made()
  const waiting = (await ask('request_to_join', { name: 'Anna/Acme', device: 'Phone', password: null })).ok
  assert.deepEqual([waiting.stage, waiting.code, waiting.request], ['waiting', '1234', 'mdb://join-request/x'])
  assert.equal((await ask('enter', { password: null, server: 'https://db.example.com' })).ok.stage, 'open')
  assert.deepEqual(told.at(-1), ['enter', '/docs/t', { password: 'made up', server: 'https://db.example.com' }])
  assert.deepEqual((await ask('read_request', { request: 'mdb://x' })).ok, { id: 'mdb://x', name: 'Anna/Acme', device: 'Phone', code: '1234', isProven: false, isOwnName: true, problems: [] })
  assert.deepEqual(await order('decide_request', { id: 'mdb://x', accept: true }), { ok: {} })
  assert.deepEqual(await order('add_own_device', { request: 'mdb://x' }), { ok: {} })
  assert.deepEqual((await ask('own_devices')).ok, [{ id: 'd1', label: 'Phone', code: '1234' }])
  assert.equal((await ask('invite', { person: 'Ben/Acme', days: 3 })).ok, 'link for Ben/Acme, 3 days')
})

test('the key of the administrator is split, and somebody comes back', async () => {
  const { ask, order, told } = made()
  const help = [{ text: 'a', password: 'b' }]
  assert.equal((await ask('recover', { password: null, device: 'New', help })).ok.stage, 'open')
  assert.deepEqual(told.at(-1), ['recover', '/docs/t', { password: 'made up', device: 'New', help, server: undefined }])
  assert.deepEqual((await ask('manage', { request: { do: 'recoveryProtection' } })).ok, { devices: 1 })
  assert.deepEqual(told.at(-1), ['manage', { do: 'recoveryProtection' }])
  await ask('request_to_be_admin', { device: 'Phone', password: null })
  assert.deepEqual(told.at(-1), ['manage', { do: 'requestToBeAdmin', label: 'Phone', password: 'made up' }])
  assert.deepEqual(await order('change_password', { from: 'a', to: 'b' }), { ok: {} })
  assert.deepEqual(told.at(-1), ['password', { from: 'a', to: 'b' }])
})

test('what is on this device is listed and deleted', async () => {
  const { ask, order, told } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  assert.deepEqual(await ask('databases'), { ok: [{ name: 'list', unsent: 2 }] })
  assert.deepEqual(await order('delete_database', { name: 'list', unsent_too: true }), { ok: {} })
  assert.deepEqual(told.at(-1), ['delete', 'list', { unsentToo: true }])
  assert.deepEqual(await ask('sync', { dbs: ['list'] }), { ok: { received: 1, sent: 2 } })
  // An administrator asked for it.
  assert.match((await ask('sync', { dbs: ['gone'] })).error, /administrator/)
  assert.equal((await ask('state')).ok.stage, 'new')
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  assert.deepEqual(await order('delete_from_device', { anyway: true }), { ok: {} })
  assert.match((await ask('databases')).error, /not open/)
})

test('devices sync with each other', async () => {
  const { ask, order, told } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  assert.deepEqual(await order('start_direct', { label: 'Phone', reach: 'network' }), { ok: {} })
  assert.deepEqual(told.at(-1), ['start', { label: 'Phone', reach: 'network' }])
  assert.deepEqual(await ask('is_direct'), { ok: true })
  assert.deepEqual((await ask('devices')).ok, [{ id: 'd2', name: 'cn=Anna/o=Acme', label: 'Tablet', isMine: true, isNearby: false }])
  assert.deepEqual((await ask('sync', { dbs: [], with: 'd2' })).ok, { received: 0, sent: 0 })
  assert.deepEqual(told.at(-1), ['with', 'd2', []])
  assert.match((await ask('sync', { dbs: [], with: 'gone' })).error, /cannot be reached/)
  assert.deepEqual(await order('cancel_sync'), { ok: {} })
})

test('drafts, and what the core reads itself', async () => {
  const { ask, order, told } = made()
  await ask('create', { label: 'List', name: 'Anna/Acme', password: 'p' })
  assert.deepEqual((await ask('create_draft', { label: 'New prices' })).ok, { tenant: { dir: 't' }, id: 'draft1', label: 'New prices', createdAt: 5 })
  assert.equal((await ask('drafts')).ok.length, 1)
  assert.deepEqual(await ask('commit_draft', { draft: 'draft1', name: 'list', ids: null }), { ok: true })
  assert.deepEqual(told.at(-1), ['commit', 'draft1', 'list', undefined])
  assert.deepEqual(await order('discard_draft', { draft: 'draft1', name: null, ids: null }), { ok: {} })
  assert.deepEqual(await ask('documents', { db: 'list', request: { do: 'readers', id: 'x' } }), { ok: null })
  await ask('documents', { db: 'list', request: { do: 'copy', id: 'x' }, other: 't' })
  assert.deepEqual(told.at(-1), ['documents', 'list', { do: 'copy', id: 'x', tenant: 'tenant-1' }])
  assert.equal((await ask('changed_documents', { db: 'list', since: null, limit: 5 })).ok.next, '7')
  assert.deepEqual(told.at(-1), ['changes', 'list', undefined, 5])
})

test('a guest needs no tenant', async () => {
  const { ask, told } = made()
  const guest = (request) => ask('guest', { tenant: undefined, request })
  assert.equal((await guest({ do: 'read', link: 'x' })).ok.needsPin, true)
  assert.deepEqual(await guest({ do: 'open', link: 'x', pin: '1' }), { error: 'that is not the PIN', kind: 'linkRefused', refused: { isLocked: false, attemptsLeft: 4 } })
  assert.deepEqual((await guest({ do: 'open', link: 'x', pin: '1234' })).ok, { fields: { title: 'Offer' }, files: [{ name: 'a.txt', data: 'AQL/' }] })
  assert.equal((await guest({ do: 'send', link: 'x', kind: 'answer', fields: { yes: true }, files: [{ name: 'b', mimeType: null, data: 'AQL/' }] })).ok, 'answer1')
  assert.deepEqual(told.at(-1)[2].files[0].data, Uint8Array.of(1, 2, 255))
  assert.match((await guest({ do: 'constructor', link: 'x' })).error, /a guest cannot/)
})
