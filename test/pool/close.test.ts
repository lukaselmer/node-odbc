import { describe, expect, it } from 'vitest'
import { pool } from '../../lib/index.ts'
import { connectionString, waitFor } from '../helpers.ts'

describe('.close()', () => {
  it('closes all connections in the pool', async () => {
    const createdPool = await pool(connectionString())
    await waitFor(() => createdPool.freeConnections.length === 10)

    await createdPool.close()
    expect(createdPool.freeConnections.length).toBe(0)
  })

  it('closes the connections it was still opening', async () => {
    const closed = await pool({ connectionString: connectionString(), initialSize: 3 })
    await closed.close()

    await openEverythingQueued()

    await waitFor(() => closed.poolSize === 0)
    expect(closed.freeConnections).toHaveLength(0)
  })

  it('closes a connection that is returned after the pool was closed', async () => {
    const closed = await pool({ connectionString: connectionString(), initialSize: 1 })
    const borrowed = await closed.connect()
    await closed.close()

    await borrowed.close()

    await waitFor(() => closed.poolSize === 0)
    expect(borrowed.connected).toBe(false)
  })

  it('rejects a request made after the pool was closed', async () => {
    const closed = await pool({ connectionString: connectionString(), initialSize: 1 })
    await closed.close()

    await expect(closed.connect()).rejects.toThrow('The pool is closed')
  })
})

/** Connections open one after the other across all pools, so a new one comes last. */
async function openEverythingQueued(): Promise<void> {
  const last = await pool({ connectionString: connectionString(), initialSize: 1 })
  await last.close()
}
