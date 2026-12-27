import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect, pool } from '../../lib/index.ts'
import type { Connection, NodeOdbcError, OdbcError } from '../../lib/index.ts'
import { connectionString } from '../helpers.ts'

const INVALID_SQL = 'SELEC 1'
const isPostgres = ['postgres', 'postgresql'].includes(process.env.DBMS ?? '')

describe('error diagnostics', () => {
  let connection: Connection

  beforeEach(async () => {
    connection = await connect(connectionString())
  })

  afterEach(async () => {
    await connection.close()
  })

  it('reports usable records for invalid SQL', async () => {
    expectUsable(await odbcErrorsOf(connection.query(INVALID_SQL)))
  })

  it('reports usable records for a missing table', async () => {
    expectUsable(await odbcErrorsOf(connection.query('SELECT * FROM a_table_that_does_not_exist_9f3a')))
  })

  it('reports usable records for an invalid prepared statement', async () => {
    const statement = await connection.createStatement()
    const prepareAndExecute = async (): Promise<void> => {
      await statement.prepare(INVALID_SQL)
      await statement.execute()
    }
    expectUsable(await odbcErrorsOf(prepareAndExecute()))
    await statement.close()
  })

  it('reports usable records from a pool', async () => {
    const connections = await pool(connectionString())
    expectUsable(await odbcErrorsOf(connections.query(INVALID_SQL)))
    await connections.close()
  })

  it.runIf(isPostgres)('returns a long message as one record', async () => {
    const errors = await odbcErrorsOf(
      connection.query(`DO $$ BEGIN RAISE EXCEPTION '%', repeat('a', 8000); END $$;`),
    )
    expectUsable(errors)
    expect(errors).toHaveLength(1)
    expect(errors[0]?.message).toMatch(/^ERROR.*a{2049}/su)
  })

  it('survives many failing queries in a row', async () => {
    for (let index = 0; index < 200; index++) {
      expectUsable(await odbcErrorsOf(connection.query(INVALID_SQL)))
    }
  })
})

async function odbcErrorsOf(work: Promise<unknown>): Promise<readonly OdbcError[]> {
  const error = await work.then(
    () => undefined,
    (reason: NodeOdbcError) => reason,
  )
  if (!error) throw new Error('Expected the driver to reject')
  return error.odbcErrors
}

function expectUsable(errors: readonly OdbcError[]): void {
  expect(errors.length).toBeGreaterThan(0)
  for (const { state, message } of errors) {
    expect(state).toMatch(/^[0-9A-Z]{5}$/u)
    expect(message).not.toBe('')
    expect(message).not.toContain('No error information available')
  }
}
