/** Load .env.local (then .env) so the scripts see the same values as `next dev`. */
export function loadEnv() {
  for (const file of ['.env.local', '.env']) {
    try {
      process.loadEnvFile(file)
    } catch {
      // Not present - fine, the next one or the real environment may have it.
    }
  }
}

export function requireEnv(name) {
  const value = process.env[name]
  if (!value) {
    console.error(`Missing ${name}. Copy .env.example to .env.local and fill it in.`)
    process.exit(1)
  }
  return value
}
