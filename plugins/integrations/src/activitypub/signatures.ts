import { createHash, createSign, createVerify, generateKeyPair } from 'node:crypto'
import { promisify } from 'node:util'

const generateKeyPairAsync = promisify(generateKeyPair)

export async function generateActorKeyPair(): Promise<
	Readonly<{ publicKeyPem: string; privateKeyPem: string }>
> {
	const { publicKey, privateKey } = await generateKeyPairAsync('rsa', {
		modulusLength: 2048,
		publicKeyEncoding: { type: 'spki', format: 'pem' },
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
	})
	return { publicKeyPem: publicKey, privateKeyPem: privateKey }
}

export function digestHeader(body: string): string {
	return `SHA-256=${createHash('sha256').update(body, 'utf8').digest('base64')}`
}

export function signRequestHeaders(
	url: URL,
	method: string,
	body: string,
	keyId: string,
	privateKeyPem: string,
	date = new Date().toUTCString(),
): Record<string, string> {
	const digest = digestHeader(body)
	const target = `${method.toLowerCase()} ${url.pathname}${url.search}`
	const signedHeaders =
		body === '' ? '(request-target) host date' : '(request-target) host date digest'
	const lines = [
		`(request-target): ${target}`,
		`host: ${url.host}`,
		`date: ${date}`,
		...(body === '' ? [] : [`digest: ${digest}`]),
	]
	const signer = createSign('rsa-sha256')
	signer.update(lines.join('\n'))
	signer.end()
	const signatureB64 = signer.sign(privateKeyPem, 'base64')
	return {
		Host: url.host,
		Date: date,
		...(body === '' ? {} : { Digest: digest }),
		Signature: `keyId="${keyId}",algorithm="rsa-sha256",headers="${signedHeaders}",signature="${signatureB64}"`,
	}
}

function parseSignatureParams(header: string): Map<string, string> {
	const params = new Map<string, string>()
	for (const part of header.split(',')) {
		const eqIdx = part.indexOf('=')
		if (eqIdx <= 0) continue
		const k = part.slice(0, eqIdx).trim()
		let v = part.slice(eqIdx + 1).trim()
		if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
			v = v.slice(1, -1)
		}
		params.set(k, v)
	}
	return params
}

export async function verifyRequestSignature(
	request: Request,
	rawBody: string,
	resolvePublicKey: (keyId: string) => Promise<string | null>,
	publicHost: string,
): Promise<Readonly<{ ok: true; keyId: string }> | Readonly<{ ok: false; reason: string }>> {
	const sigHeader = request.headers.get('signature')
	if (!sigHeader) return { ok: false, reason: 'missing Signature header' }
	const params = parseSignatureParams(sigHeader)
	const keyId = params.get('keyId')
	const signature = params.get('signature')
	if (!keyId || !signature) return { ok: false, reason: 'incomplete Signature parameters' }

	const expectedDigest = digestHeader(rawBody)
	const sentDigest = request.headers.get('digest')
	if (rawBody !== '' && sentDigest !== expectedDigest) {
		return { ok: false, reason: 'Digest mismatch' }
	}

	const sentDate = request.headers.get('date')
	const parsedDate = sentDate ? Date.parse(sentDate) : Number.NaN
	if (!Number.isFinite(parsedDate) || Math.abs(Date.now() - parsedDate) > 12 * 3_600_000)
		return { ok: false, reason: 'Invalid or expired signature date' }

	const headerNames = (params.get('headers') ?? '').toLowerCase().split(/\s+/u).filter(Boolean)
	if (!['(request-target)', 'host', 'date', 'digest'].every((h) => headerNames.includes(h)))
		return { ok: false, reason: 'Missing signed header' }
	const publicKeyPem = await resolvePublicKey(keyId)
	if (!publicKeyPem) return { ok: false, reason: 'unable to resolve public key' }

	const url = new URL(request.url)
	const lines = headerNames.map((name) => {
		const lower = name.toLowerCase()
		if (lower === '(request-target)') {
			return `(request-target): ${request.method.toLowerCase()} ${url.pathname}${url.search}`
		}
		if (lower === 'host') return `host: ${publicHost}`
		return `${lower}: ${request.headers.get(lower) ?? ''}`
	})

	const verifier = createVerify('rsa-sha256')
	verifier.update(lines.join('\n'))
	verifier.end()
	const valid = verifier.verify(publicKeyPem, signature, 'base64')
	return valid ? { ok: true, keyId } : { ok: false, reason: 'invalid RSA signature' }
}
