import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect, pool } from '../../lib/index.ts'
import type { Connection, ConnectionParameters } from '../../lib/index.ts'
import { firstRow, qualifiedTable } from '../helpers.ts'

type Row = Record<string, unknown>

const windows1252Connection = process.env.WIN1252_CONNECTION_STRING

describe.skipIf(!windows1252Connection)('a driver that exchanges text in windows-1252', () => {
  let connection: Connection

  beforeEach(async () => {
    connection = await connect(windows1252Options())
  })

  afterEach(async () => {
    await connection.close()
  })

  it('reads text as it is stored', async () => {
    const rows = await connection.query<Row>(`SELECT U&'Z\\00FCrich \\20AC' AS CITY`)

    expect(firstRow(rows)).toEqual({ CITY: 'Zürich €' })
  })

  it('stores a parameter that fills its column, and finds it again', async () => {
    const name = 'ä'.repeat(24)
    await connection.query(`INSERT INTO ${qualifiedTable()} VALUES(?, ?, ?)`, [1, name, 1])

    const rows = await connection.query<Row>(
      `SELECT NAME, LENGTH(NAME) AS LENGTH FROM ${qualifiedTable()} WHERE NAME = ?`,
      [name],
    )

    expect(firstRow(rows)).toEqual({ NAME: name, LENGTH: 24 })
  })

  it('binds a parameter of a prepared statement', async () => {
    const statement = await connection.createStatement()
    await statement.prepare('SELECT ASCII(?) AS CODE')
    await statement.bind(['ü'])

    const rows = await statement.execute<Row>()

    expect(firstRow(rows)).toEqual({ CODE: 0xfc })
    await statement.close()
  })

  it('reads a value longer than one SQLGetData call returns', async () => {
    const rows = await connection.query<Row>(`SELECT REPEAT(U&'\\00E4', 5000) AS LONG`)

    expect(firstRow(rows)).toEqual({ LONG: 'ä'.repeat(5000) })
  })

  it('takes umlauts in the statement, and in the names of columns', async () => {
    const queried = await connection.query<Row>(`SELECT 'Köniz' AS "GRÖSSE"`)
    const statement = await connection.createStatement()
    await statement.prepare(`SELECT 'Köniz' AS "GRÖSSE"`)
    const prepared = await statement.execute<Row>()

    expect(queried[0]).toEqual({ GRÖSSE: 'Köniz' })
    expect(queried.statement).toBe(`SELECT 'Köniz' AS "GRÖSSE"`)
    expect(prepared[0]).toEqual({ GRÖSSE: 'Köniz' })
    await statement.close()
  })

  it('counts the rows of a statement with umlauts, and reports why one fails', async () => {
    const inserted = await connection.query(
      `INSERT INTO ${qualifiedTable()} VALUES(?, 'Köniz', ?)`,
      [1, 1],
    )
    const failing = connection.query(`SELECT "ä" FROM ${qualifiedTable()}`)

    expect(inserted.count).toBe(1)
    await expect(failing).rejects.toMatchObject({ odbcErrors: [{ state: '42703' }] })
  })

  it('takes umlauts in the names given to the catalog functions', async () => {
    await connection.query('CREATE TABLE "zürich" ("strasse" INTEGER)')

    const columns = await connection.columns<Row>(null, null, 'zürich', null)
    await connection.query('DROP TABLE "zürich"')

    expect(columns).toHaveLength(1)
    expect(firstRow(columns)).toMatchObject({ TABLE_NAME: 'zürich', COLUMN_NAME: 'strasse' })
  })

  it('rejects a parameter windows-1252 cannot hold, instead of storing another one', async () => {
    const insert = connection.query(`INSERT INTO ${qualifiedTable()} VALUES(?, ?, ?)`, [1, 'čas', 1])

    await expect(insert).rejects.toThrow('"č" (U+010D) does not exist in windows-1252')
  })

  it('hands the encoding to the connections of a pool', async () => {
    const connections = await pool({ ...windows1252Options(), initialSize: 1 })

    const rows = await connections.query<Row>(`SELECT U&'\\00FC' AS LETTER`)

    expect(firstRow(rows)).toEqual({ LETTER: 'ü' })
    await connections.close()
  })
})

describe('the encoding option', () => {
  it.each(['windows-1525', 'utf-16le', 'shift_jis'])('rejects %s', async (encoding) => {
    await expect(connect({ connectionString: 'DSN=unused', encoding })).rejects.toThrow(
      `"${encoding}" is not an encoding a driver can exchange text in`,
    )
  })
})

function windows1252Options(): ConnectionParameters {
  return { connectionString: windows1252Connection ?? '', encoding: 'windows-1252' }
}
