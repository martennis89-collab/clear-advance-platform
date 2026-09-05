/**
 * A stand-in for a client's Stape container, for verification only.
 *
 * Accepts the delivery payload, checks the bearer secret, and writes what it
 * received to a file so a test can assert on it. Start it with a port and a
 * secret:
 *
 *   node scripts/mock-container.mjs 4310 test-secret received.json
 */
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const [port, secret, outFile] = process.argv.slice(2)
const received = []

const server = createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405).end()
    return
  }

  const auth = req.headers.authorization
  if (secret && auth !== `Bearer ${secret}`) {
    res.writeHead(401).end(JSON.stringify({ error: 'unauthorized' }))
    return
  }

  let body = ''
  req.on('data', (chunk) => {
    body += chunk
  })
  req.on('end', () => {
    try {
      received.push(JSON.parse(body))
      if (outFile) writeFileSync(outFile, JSON.stringify(received, null, 1), 'utf8')
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
    } catch {
      res.writeHead(400).end('{"error":"invalid_json"}')
    }
  })
})

server.listen(Number(port), '127.0.0.1', () => {
  console.log(`mock container listening on ${port}`)
})
