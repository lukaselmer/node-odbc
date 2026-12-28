// The scenarios that froze or hung the process before 2.7.3, and that PostgreSQL cannot
// reproduce: it tolerates every cross-thread ODBC call that the Actian driver deadlocks on.
//
// Run against a real Ingres. See docs/ingresTesting.md.

import assert from 'node:assert/strict'
import { connect } from '../../lib/index.ts'
import type { NodeOdbcError } from '../../lib/index.ts'

const CS = process.env.SMOKE_CONNECTION_STRING ?? 'DSN=your_ingres_dsn'

// A heartbeat proves the event loop is alive: the old bug froze the whole process.
const MAX_STALL_MS = 1000
let lastBeat = Date.now()
let longestStall = 0
const heartbeat = setInterval(beat, 50)

const failures: string[] = []

await scenario('close after rejected parameterised query', async () => {
  console.log('1. parameterised query against SQL the server rejects, then close')
  const connection = await connect(CS)
  await rejectsStatement(connection.query('SELEC ?', [1]))
  await withTimeout(connection.close(), 15_000, 'close after failed parameterised query')
})

await scenario('close after failed query in transaction', async () => {
  console.log('2. failed query inside an open transaction, then close')
  const connection = await connect(CS)
  await connection.beginTransaction()
  await rejectsStatement(connection.query('SELEC 1'))
  await withTimeout(connection.close(), 15_000, 'close with open transaction')
})

await scenario('20 connect/close cycles', async () => {
  console.log('3. many connections opened and closed in sequence')
  for (let index = 0; index < 20; index++) {
    const connection = await connect(CS)
    await connection.query('SELECT first 1 table_name FROM iitables')
    await withTimeout(connection.close(), 15_000, `close #${index}`)
  }
})

await scenario('8 concurrent connections', async () => {
  console.log('4. concurrent queries on separate connections')
  const work = Array.from({ length: 8 }, async () => {
    const connection = await connect(CS)
    await connection.query('SELECT first 5 table_name FROM iitables')
    await connection.close()
  })
  await withTimeout(Promise.all(work), 30_000, 'concurrent connections')
})

beat()
clearInterval(heartbeat)
console.log(`\nlongest event loop stall: ${longestStall}ms`)
if (longestStall > MAX_STALL_MS) failures.push('event loop stalled')

if (failures.length > 0) console.error(`Failed: ${failures.join(', ')}`)
else console.log('All Ingres deadlock scenarios passed.')

// A connection that hangs would keep the process alive.
process.exit(failures.length > 0 ? 1 : 0)

function beat(): void {
  const now = Date.now()
  longestStall = Math.max(longestStall, now - lastBeat)
  lastBeat = now
}

async function scenario(label: string, run: () => Promise<void>): Promise<void> {
  const started = Date.now()
  try {
    await run()
    console.log(`  ✓ ${label} (${Date.now() - started}ms)`)
  } catch (error) {
    failures.push(label)
    console.error(`  ✗ ${label} failed after ${Date.now() - started}ms: ${(error as Error).message}`)
  }
}

/** A lost connection rejects as well, but says nothing about closing after a rejected statement. */
async function rejectsStatement(work: Promise<unknown>): Promise<void> {
  await assert.rejects(work, (error: NodeOdbcError) => {
    const states = error.odbcErrors.map(({ state }) => state)
    assert.ok(states.length > 0 && states.every((state) => !state.startsWith('08')), error.message)
    return true
  })
}

async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`TIMED OUT after ${ms}ms: ${what}`)), ms)
    }),
  ])
}
