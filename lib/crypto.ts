/**
 * Encryption for the one kind of secret this database is allowed to hold.
 *
 * A Meta Conversions API token is scoped to a single pixel and can only send
 * events - it cannot spend money, change campaigns or read the account. But it
 * can poison a client's optimisation, so it is stored as ciphertext and the key
 * lives in the environment rather than the database. A dump on its own
 * therefore decrypts nothing.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12

function key(): Buffer {
  const raw = process.env.CREDENTIAL_ENCRYPTION_KEY
  if (!raw) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY is not set. Generate one with: openssl rand -hex 32',
    )
  }
  const buf = Buffer.from(raw, 'hex')
  if (buf.length !== 32) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY must be 32 bytes, i.e. 64 hex characters')
  }
  return buf
}

/** Returns `iv:tag:ciphertext`, all base64. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, key(), iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return [
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    ciphertext.toString('base64'),
  ].join(':')
}

export function decryptSecret(stored: string): string {
  const [iv, tag, ciphertext] = stored.split(':')
  if (!iv || !tag || !ciphertext) throw new Error('stored secret is malformed')
  const decipher = createDecipheriv(ALGORITHM, key(), Buffer.from(iv, 'base64'))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}

/**
 * What an operator sees instead of the token. Enough to tell which credential
 * is set, useless to anyone who reads it.
 */
export function secretHint(plaintext: string): string {
  return plaintext.length <= 4 ? '••••' : `••••${plaintext.slice(-4)}`
}
