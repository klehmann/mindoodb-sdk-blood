// Only for trying: putting a tenant on a server takes somebody who may do that there. `bindings/blood/scripts/server.sh identity SIMULATOR` of mindoodb-rs
// leaves their identity in the documents of the app, and it is deleted when it is not needed any more.
import { services } from 'blood-native'
import { File, Paths } from 'expo-file-system'
import { mindoodb } from 'mindoodb-blood-native'

services.add('server-admin', {
  async publish(tenant, url) {
    const file = new File(Paths.document, 'server-admin.json')
    if (!file.exists) return JSON.stringify({ error: 'This phone has no identity for the server, see scripts/server.sh' })
    const { identity, password } = JSON.parse(await file.text())
    const answer = await mindoodb.ask({ m: 'publish', tenant, url, identity: JSON.stringify(identity), identity_password: password })
    if (!JSON.parse(answer).error) file.delete()
    return answer
  },
})
