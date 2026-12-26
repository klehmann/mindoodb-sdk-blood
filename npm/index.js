// In the index.js of an app in Blood Native: `import 'mindoodb-blood-native'`, next to `import 'blood-native/entry'`.
import { services } from 'blood-native'
import { Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import * as sdk from 'mindoodb-react-native'
import { AppState } from 'react-native'
import { module } from './ask.js'

const KEY = 'mindoodb'
let known
/** Nobody types it: it is made at the first start and stays in the keychain. */
const keychain = () => (known ??= password().catch((e) => { known = undefined; throw e }))
async function password() {
  const kept = await SecureStore.getItemAsync(KEY)
  if (kept) return kept
  const made = sdk.newPassword()
  await SecureStore.setItemAsync(KEY, made)
  return made
}

const place = (name) => (/^(\/|file:)/.test(name) ? name : `${Paths.document.uri}${encodeURIComponent(name)}`)

// Tenants stay open when this file is loaded again after a change, what listened to them does not.
const shared = (globalThis.__mindoodbBlood ??= { tenants: new Map() })
shared.stop?.()
export const mindoodb = module({ sdk, place, keychain, tenants: shared.tenants })
const app = AppState.addEventListener('change', (now) => {
  if (now === 'active') mindoodb.wake()
  if (now === 'background') mindoodb.pause()
})
shared.stop = () => {
  mindoodb.stop()
  app.remove()
}
services.add('mindoodb', mindoodb)
