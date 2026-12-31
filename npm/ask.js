// Answers the questions of the Blood package `mindoodb` with mindoodb-react-native. The format is that of `mdb-c`, which answers
// the same ones in programs on a computer. Without React Native in it, so Node can test it.

const message = (e) => String(e?.message ?? e)
const row = ({ id, ...rest }) => ({ docId: id, ...rest })

const PIECE = 0x8000
function toBase64(data) {
  let text = ''
  for (let i = 0; i < data.length; i += PIECE) text += String.fromCharCode(...data.subarray(i, i + PIECE))
  return btoa(text)
}
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

const steps = {
  set: (e, s) => e.set(s.field, s.value),
  remove: (e, s) => e.remove(s.field),
  add: (e, s) => e.add(s.field, s.amount),
  insert: (e, s) => (s.at === undefined ? e.append(s.field, ...s.values) : e.insert(s.field, s.at, ...s.values)),
  take: (e, s) => e.removeItems(s.field, s.at, s.count),
  write: (e, s) => e.write(s.field, s.text),
  splice: (e, s) => e.replaceText(s.field, s.at, s.delete, s.insert),
}
function make(edits, step) {
  if (!Object.hasOwn(steps, step.do)) throw new Error(`there is no step \`${step.do}\` in an app`)
  steps[step.do](edits, step)
}

/**
 * `sdk` is mindoodb-react-native. `place(name)` makes a directory out of the name of a tenant, `keychain()` gives the password
 * for `null`. `tenants` holds the ones that are open; it should outlive a reload of the code.
 */
export function module({ sdk, place, keychain, tenants = new Map() }) {
  const { Tenant, Guests } = sdk
  const listeners = new Set()
  const opening = new Set()

  const tenant = (name) => {
    const open = tenants.get(name)
    if (!open) throw new Error('this tenant is not open')
    return open
  }
  const secret = async (password) => password ?? (await keychain())

  async function state(name) {
    const open = tenants.get(name)
    const code = open ? undefined : await Tenant.waitingCode(place(name))
    return {
      stage: open ? 'open' : code ? 'waiting' : (await Tenant.exists(place(name))) ? 'closed' : 'new',
      code: code ?? '',
      request: (code && (await Tenant.waitingRequest(place(name)))) ?? '',
      label: open ? await open.label() : '',
      id: open?.id ?? '',
      isAdmin: open?.isAdmin ?? false,
      server: (await open?.server()) ?? '',
    }
  }
  /** Nobody opens the same one twice. */
  async function keep(name, make) {
    if (tenants.has(name) || opening.has(name)) throw new Error('this tenant is already open')
    opening.add(name)
    try {
      const made = await make(place(name))
      if (made) tenants.set(name, made)
    } finally {
      opening.delete(name)
    }
    return state(name)
  }

  function close(name) {
    for (const l of [...listeners]) if (l.tenant === name) l.remove()
    const open = tenants.get(name)
    tenants.delete(name)
    open?.close()
  }

  /** What `Tenant` hands every request to. Its functions read and give the JSON that `mdb-c` does, too. */
  const core = (name) => tenant(name).core
  const manage = async (name, request) => JSON.parse(await core(name).manage(JSON.stringify(request)))
  const draft = (dir) => ({ id, label, created }) => ({ tenant: { dir }, id, label, createdAt: created.getTime() })
  const maybe = (value) => value ?? undefined
  const guest = {
    read: ({ link }) => Guests.read(link),
    async open({ link, pin }) {
      const { fields, files } = await Guests.open(link, { pin })
      return { fields, files: files.map((f) => ({ ...f, data: toBase64(f.data) })) }
    },
    send: ({ link, pin, kind, fields, files }) =>
      Guests.send(link, { pin, type: kind, fields, files: files.map((f) => ({ ...f, mimeType: maybe(f.mimeType), data: fromBase64(f.data) })) }),
  }

  const answers = {
    // ---- the tenant
    state: ({ tenant }) => state(tenant),
    create: (a) => keep(a.tenant, async (at) => Tenant.create(at, { label: a.label, name: a.name, password: await secret(a.password) })),
    open: (a) => keep(a.tenant, async (at) => Tenant.open(at, { password: await secret(a.password) })),
    async join({ tenant, link, name, device, password }) {
      await Tenant.askToJoin(place(tenant), { link, name, device, password: await secret(password) })
      return state(tenant)
    },
    async request_to_join({ tenant, name, device, password }) {
      await Tenant.requestToJoin(place(tenant), { name, device, password: await secret(password) })
      return state(tenant)
    },
    enter: (a) => keep(a.tenant, async (at) => Tenant.enter(at, { password: await secret(a.password), server: a.server || undefined })),
    close: async (a) => close(a.tenant),
    async publish(a) {
      await tenant(a.tenant).publish(a.url, a.identity ? { file: a.identity, password: a.identity_password } : undefined)
      // Whoever wanted to hear of the server, or by it, did so before there was one.
      for (const l of listeners) if (l.tenant === a.tenant && (!l.db || l.live)) l.begin()
      return state(a.tenant)
    },
    invite: (a) => tenant(a.tenant).invite({ days: a.days, person: maybe(a.person) }),
    join_requests: (a) => tenant(a.tenant).joinRequests(),
    read_request: (a) => tenant(a.tenant).readRequest(a.request),
    decide_request: (a) => tenant(a.tenant).decideRequest({ id: a.id }, a.accept),
    can_add_devices: (a) => tenant(a.tenant).canAddDevices(),
    add_own_device: (a) => tenant(a.tenant).addOwnDevice(a.request),
    own_devices: async (a) => (await tenant(a.tenant).ownDevices()).map(({ id, label, code }) => ({ id, label, code })),
    remove_own_device: (a) => tenant(a.tenant).removeOwnDevice({ id: a.id }),
    // All that administrators do, keys, guests and recovery.
    manage: (a) => manage(a.tenant, a.request),
    request_to_be_admin: async (a) => manage(a.tenant, { do: 'requestToBeAdmin', label: a.device, password: await secret(a.password) }),
    async ask_for_admin_key_and_wait(a) {
      const { openUntil, ...state } = await tenant(a.tenant).adminKey.askAndWait(a.reason, { timeout: a.seconds * 1000 })
      return { ...state, until: openUntil?.getTime() ?? null }
    },
    guest: ({ request }) => {
      if (!Object.hasOwn(guest, request.do)) throw new Error(`a guest cannot \`${request.do}\``)
      return guest[request.do](request)
    },
    change_password: (a) => tenant(a.tenant).changePassword({ from: a.from, to: a.to }),
    recover: (a) => keep(a.tenant, async (at) => Tenant.recover(at, { password: await secret(a.password), device: a.device, help: a.help, server: a.server })),
    databases: async (a) => (await tenant(a.tenant).databases()).map(({ name, unsent }) => ({ name, unsent: Number(unsent) })),
    delete_database: (a) => tenant(a.tenant).deleteDatabase(a.name, { unsentToo: a.unsent_too }),
    async delete_from_device(a) {
      await tenant(a.tenant).deleteFromDevice({ anyway: a.anyway })
      close(a.tenant)
    },
    async sync(a) {
      try {
        const with_ = a.with && (await tenant(a.tenant).devices()).find((d) => d.id === a.with)
        if (a.with && !with_) throw new Error('this device cannot be reached')
        const { received, sent } = await (with_ ? tenant(a.tenant).syncWith(with_, a.dbs) : tenant(a.tenant).sync(a.dbs))
        return { received, sent }
      } catch (e) {
        // An administrator had it deleted from this device, and nothing works with it any more.
        if (tenants.has(a.tenant) && !(await Tenant.exists(place(a.tenant)))) close(a.tenant)
        throw e
      }
    },

    cancel_sync: (a) => tenant(a.tenant).cancelSync(),
    start_direct: (a) => tenant(a.tenant).startDirect({ label: a.label, reach: a.reach }),
    stop_direct: (a) => tenant(a.tenant).stopDirect(),
    is_direct: (a) => tenant(a.tenant).isDirect,
    devices: async (a) => (await tenant(a.tenant).devices()).map(({ id, name, label, isMine, isNearby }) => ({ id, name, label, isMine, isNearby })),

    // ---- drafts
    create_draft: async (a) => draft(a.tenant)(await tenant(a.tenant).createDraft(maybe(a.label))),
    drafts: async (a) => (await tenant(a.tenant).drafts()).map(draft(a.tenant)),
    draft_changes: async (a) => JSON.parse(await core(a.tenant).draftChanges(a.draft, maybe(a.name))),
    draft_difference: async (a) => JSON.parse(await core(a.tenant).draftDiff(a.draft, a.name, a.id)),
    commit_draft: async (a) => JSON.parse(await core(a.tenant).commitDraft(a.draft, maybe(a.name), maybe(a.ids))).finished,
    discard_draft: (a) => core(a.tenant).discardDraft(a.draft, maybe(a.name), maybe(a.ids)),

    // ---- documents
    create_doc: (a, db) => db.create(a.fields),
    doc: async (a, db) => (a.after ? db.documentAfter(a.id, { id: a.after }) : db.document(a.id)),
    update_doc: (a, db) => db.update(a.id, a.fields),
    edit_doc: (a, db) => db.edit(a.id, (edits) => { for (const step of a.steps) make(edits, step) }, a.since ? { version: a.since } : undefined),
    text: (a, db) => db.text(a.id, a.field),
    delete_doc: (a, db) => db.delete(a.id),
    undelete_doc: (a, db) => db.undelete(a.id),
    async history(a, db) {
      const { changes, next } = await db.history(a.id, a.from, a.limit)
      return { changes: changes.map(({ date, agent, ...c }) => ({ ...c, at: date.getTime(), attribution: agent })), next }
    },
    restore_doc: (a, db) => db.restore(a.id, { id: a.change }),

    // Readers, copies and conflicts.
    async documents({ request, other, ...a }) {
      const what = other ? { ...request, tenant: tenant(other).id } : request
      return JSON.parse(await core(a.tenant).documents(a.db, JSON.stringify(what)))
    },
    changed_documents: async (a) => JSON.parse(await core(a.tenant).changesSince(a.db, maybe(a.since), a.limit)),

    // ---- finding them
    // The SDK takes the words of a text search, not the object around them.
    query: async ({ query: { text, ...query } }, db) => ({ rows: (await db.query({ ...query, ...(text ? { text: text.query } : {}) })).map(row) }),
    view: (a, db) => db.view(a.design, a.page),
    aggregate: (a, db) => db.aggregate(a.query),
    enable_queries: (a, db) => db.enableQueries(a.fields),
    enable_search: (a, db) => db.enableSearch(a.fields, { vectors: a.vectors }),
    search: async (a, db) => (await db.search(a.words, a.limit)).map(row),

    // ---- files
    files: async (a, db) => (await db.files(a.id)).map(({ id, ...f }) => ({ attachmentId: id, ...f })),
    add_file: (a, db) => db.addFileFrom(a.id, a.path, { fileName: a.file_name, mimeType: a.mime_type }),
    save_file: (a, db) => db.saveFile(a.id, a.file, a.path),
    remove_file: (a, db) => db.removeFile(a.id, a.file),
  }

  async function ask(question) {
    try {
      const answer = Object.hasOwn(answers, question.m) ? answers[question.m] : undefined
      if (!answer) throw new Error(`there is no \`${question.m}\` in an app`)
      const ok = await answer(question, question.db === undefined ? undefined : tenant(question.tenant).database(question.db))
      return JSON.stringify({ ok: question.done ? {} : (ok ?? null) })
    } catch (e) {
      // A guest whose PIN is wrong, or whose link does not work any more.
      const refused = e?.name === 'GuestRefused' ? { isLocked: e.isLocked, attemptsLeft: e.attemptsLeft } : undefined
      return JSON.stringify({ error: message(e) || 'unknown', kind: e?.kind, retryAfter: e?.retryAfter, refused })
    }
  }

  const problem = (why) => { for (const l of listeners) if (l.problems) l.run(why) }

  return {
    ask,
    /** For what nobody waits for: if it fails, whoever listens to `problems` hears why. */
    async tell(question) {
      const { error } = JSON.parse(await ask(question))
      if (error) problem(error)
    },
    /** `changes` of a database, or without one what is new on the server, `live` messages of a database, and `problems`. */
    addListener(event, run, name, db, key) {
      if (!['changes', 'live', 'problems'].includes(event)) throw new Error(`mindoodb has no event ${event}`)
      const l = { run, tenant: name, db, problems: event === 'problems', live: event === 'live', stop: undefined }
      l.begin = () => {
        l.stop?.()
        if (l.problems) return
        if (l.live) {
          const heard = ({ from, kind, data, date }) => run(JSON.stringify({ from, kind, data, at: date.getTime() }))
          l.stop = tenant(name).database(db).live(maybe(key)).onMessage(heard, (e) => problem(message(e)))
          return
        }
        const changed = () => run('')
        l.stop = db === undefined ? tenant(name).onServerChange(changed, () => {}) : tenant(name).database(db).onChange(changed, () => {})
      }
      l.remove = () => {
        l.stop?.()
        l.stop = undefined
        listeners.delete(l)
      }
      l.begin()
      listeners.add(l)
      return { remove: l.remove }
    },
    /** The app came back: time to look at the server. */
    wake() {
      for (const l of listeners) if (!l.problems && l.db === undefined) l.run('')
    },
    pause: () => Promise.allSettled([...tenants.values()].map((t) => t.pause())),
    /** Before the code is loaded again: what follows a tenant is native and would go on. */
    stop() {
      for (const l of [...listeners]) l.remove()
    },
  }
}
