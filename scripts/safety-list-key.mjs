// Makes a spare key for the plugin market's safety list and prints it. Keep the private line
// offline; publish only the public one, in PLUXUM_SAFETY_LIST_KEYS next to the market's own key.
//   node scripts/safety-list-key.mjs spare-2027
import { generateKeyPairSync } from 'node:crypto'

const kid = process.argv[2] ?? ''
if (!/^[\w.-]+$/.test(kid)) {
	console.error('Usage: node scripts/safety-list-key.mjs <key id: letters, digits, "-", "_", ".">')
	process.exit(1)
}
const { x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' })
console.log(`Public, for PLUXUM_SAFETY_LIST_KEYS:\n${kid}:${x}\n`)
console.log(
	`Private, for SAFETY_LIST_SIGNING_KEY secret or offline backup:\n${JSON.stringify({ kid, x, d })}`,
)
