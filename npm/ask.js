// Answers the questions of the Blood package `mindoodb` with mindoodb-react-native. The format is that of `mdb-c`, which answers
// the same ones in programs on a computer. Without React Native in it, so Node can test it.

const message = (e) => String(e?.message ?? e)
const request = ({ id, name, device, code, isProven, isOwnName, problems }) => ({ id, name, device, code, proven: isProven, own_name: isOwnName, problems })
const row = ({ id, ...rest }) => ({ docId: id, ...rest })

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
  const { Tenant } = sdk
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
      admin: open?.isAdmin ?? false,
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
    enter: (a) => keep(a.tenant, async (at) => Tenant.enter(at, { password: await secret(a.password), server: a.server })),
    close: async (a) => close(a.tenant),
    async publish(a) {
      await tenant(a.tenant).publish(a.url, a.identity ? { file: a.identity, password: a.identity_password } : undefined)
      // Whoever wanted to hear of the server did so before there was one.
      for (const l of listeners) if (l.tenant === a.tenant && !l.db) l.begin()
      return state(a.tenant)
    },
    invite: (a) => tenant(a.tenant).invite({ person: a.person }),
    join_requests: async (a) => (await tenant(a.tenant).joinRequests()).map(request),
    read_request: async (a) => request(await tenant(a.tenant).readRequest(a.request)),
    decide: (a) => tenant(a.tenant).decideRequest({ id: a.id }, a.accept),
    can_add_devices: (a) => tenant(a.tenant).canAddDevices(),
    add_own_device: (a) => tenant(a.tenant).addOwnDevice(a.request),
    own_devices: async (a) => (await tenant(a.tenant).ownDevices()).map(({ id, label, code }) => ({ id, label, code })),
    remove_own_device: (a) => tenant(a.tenant).removeOwnDevice({ id: a.id }),
    async admin_key(a) {
      const { access, openUntil, devices } = await tenant(a.tenant).adminKey.state()
      return { access, until: openUntil?.getTime() ?? 0, devices }
    },
    share_admin_key: (a) => tenant(a.tenant).adminKey.share(),
    ask_for_admin_key: (a) => tenant(a.tenant).adminKey.ask(a.reason),
    open_admin_key: (a) => tenant(a.tenant).adminKey.open(a.code),
    lock_admin_key: (a) => tenant(a.tenant).adminKey.lock(),
    admin_key_requests: async (a) => (await tenant(a.tenant).adminKey.requests()).map(({ id, device, reason }) => ({ id, device, reason })),
    answer_admin_key: (a) => tenant(a.tenant).adminKey.answer({ id: a.id }, a.allow),
    set_recovery_contacts: (a) => tenant(a.tenant).recovery.setContacts(a.names),
    remove_recovery_contacts: (a) => tenant(a.tenant).recovery.removeContacts(),
    people_to_help: (a) => tenant(a.tenant).recovery.peopleToHelp(),
    help_to_recover: (a) => tenant(a.tenant).recovery.help(a.name),
    create_recovery_sheet: (a) => tenant(a.tenant).recovery.createSheet({ password: a.sheet_password }),
    remove_recovery_sheets: (a) => tenant(a.tenant).recovery.removeSheets(),
    async recovery_protection(a) {
      const { devices, hasContacts, hasSheet, isProtected } = await tenant(a.tenant).recovery.protection()
      return { devices, contacts: hasContacts, sheet: hasSheet, protected: isProtected }
    },
    recover: (a) => keep(a.tenant, async (at) => Tenant.recover(at, { password: await secret(a.password), device: a.device, help: a.help, server: a.server })),
    databases: async (a) => (await tenant(a.tenant).databases()).map(({ name, unsent }) => ({ name, unsent: Number(unsent) })),
    delete_database: (a) => tenant(a.tenant).deleteDatabase(a.name, { unsentToo: a.unsent_too }),
    async delete_from_device(a) {
      await tenant(a.tenant).deleteFromDevice({ anyway: a.anyway })
      close(a.tenant)
    },
    async sync(a) {
      try {
        const { received, sent } = await tenant(a.tenant).sync(a.dbs)
        return { received, sent }
      } catch (e) {
        // An administrator had it deleted from this device, and nothing works with it any more.
        if (tenants.has(a.tenant) && !(await Tenant.exists(place(a.tenant)))) close(a.tenant)
        throw e
      }
    },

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
      return { changes: changes.map(({ date, ...c }) => ({ ...c, at: date.getTime() })), next }
    },
    restore_doc: (a, db) => db.restore(a.id, { id: a.change }),

    // ---- finding them
    // The SDK takes the words of a text search, not the object around them.
    query: async ({ query: { text, ...query } }, db) => ({ rows: (await db.query({ ...query, ...(text ? { text: text.query } : {}) })).map(row) }),
    view: (a, db) => db.view(a.design, a.page),
    enable_fields: (a, db) => db.enableQueriesIn({ fields: a.config.include }),
    enable_search: (a, db) => db.enableSearchIn({ fields: a.config.include }),
    search: async (a, db) => (await db.search(a.words, a.limit)).map(row),

    // ---- files
    files: async (a, db) => (await db.files(a.id)).map(({ id, ...f }) => ({ attachmentId: id, ...f })),
    add_file: (a, db) => db.addFileFrom(a.id, a.path, { fileName: a.file_name, mimeType: a.mime_type }),
    save_file: (a, db) => db.saveFile(a.id, a.file, a.path),
    remove_file: (a, db) => db.removeFile(a.id, a.file),
  }
  /** What answers without anything, so that a question with an answer never gets this instead. */
  const silent = new Set(['close', 'decide', 'add_own_device', 'remove_own_device', 'ask_for_admin_key', 'open_admin_key', 'lock_admin_key', 'answer_admin_key', 'set_recovery_contacts', 'remove_recovery_contacts', 'remove_recovery_sheets', 'delete_database', 'delete_from_device', 'update_doc', 'edit_doc', 'delete_doc', 'undelete_doc', 'restore_doc', 'enable_fields', 'enable_search', 'save_file', 'remove_file'])

  async function ask(question) {
    try {
      const answer = Object.hasOwn(answers, question.m) ? answers[question.m] : undefined
      if (!answer) throw new Error(`there is no \`${question.m}\` in an app`)
      const ok = await answer(question, question.db === undefined ? undefined : tenant(question.tenant).database(question.db))
      return JSON.stringify({ ok: silent.has(question.m) ? {} : (ok ?? null) })
    } catch (e) {
      return JSON.stringify({ error: message(e) || 'unknown' })
    }
  }

  return {
    ask,
    /** For what nobody waits for: if it fails, whoever listens to `problems` hears why. */
    async tell(question) {
      const { error } = JSON.parse(await ask(question))
      if (error) for (const l of listeners) if (l.problems) l.run(error)
    },
    /** `changes` of a database, or without one what is new on the server, and `problems`. */
    addListener(event, run, name, db) {
      if (event !== 'changes' && event !== 'problems') throw new Error(`mindoodb has no event ${event}`)
      const l = { run, tenant: name, db, problems: event === 'problems', stop: undefined }
      l.begin = () => {
        l.stop?.()
        if (l.problems) return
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
