import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect } from '../../lib/index.ts'
import type { Connection } from '../../lib/index.ts'
import { connectionString, firstRow } from '../helpers.ts'

describe.skipIf(process.env.DBMS !== 'postgres')('a connection that is lost', () => {
  let connection: Connection

  beforeEach(async () => {
    connection = await connect(`${connectionString()};UseDeclareFetch=1;Fetch=1`)
  })

  afterEach(async () => {
    await connection.close()
    expect(connection.connected).toBe(false)
  })

  it('still answers when it was lost while reading rows', async () => {
    const processId = await processIdOf(connection)
    const reading = expect(connection.query('SELECT generate_series(1, 10000000)')).rejects.toThrow()

    await terminate(processId)

    await reading
    await expect(connection.query('SELECT 1')).rejects.toThrow()
  })

  it('still answers when it was lost while idle', async () => {
    await terminate(await processIdOf(connection))

    await expect(connection.query('SELECT 1')).rejects.toThrow()
    await expect(connection.query('SELECT 1')).rejects.toThrow()
  })
})

async function processIdOf(connection: Connection): Promise<number> {
  const rows = await connection.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
  return Number(firstRow(rows).PID)
}

async function terminate(processId: number): Promise<void> {
  const admin = await connect(connectionString())
  await admin.query('SELECT pg_terminate_backend(?)', [processId])
  await admin.close()
}
