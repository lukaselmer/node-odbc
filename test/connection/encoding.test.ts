import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connect, pool } from '../../lib/index.ts'
import type { Connection, ConnectionParameters, TextEncoding } from '../../lib/index.ts'
import { firstRow, qualifiedTable, schema } from '../helpers.ts'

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

  it('rejects a statement with an umlaut, instead of sending it in UTF-8', async () => {
    const statement = await connection.createStatement()
    const message = 'A statement can only hold ASCII when the encoding of the connection is windows-1252'

    await expect(connection.query(`SELECT 'Köniz' AS CITY`)).rejects.toThrow(message)
    await expect(statement.prepare(`SELECT 'Köniz' AS CITY`)).rejects.toThrow(message)
    await statement.close()
  })

  it('rejects a parameter windows-1252 cannot hold, instead of storing another one', async () => {
    const insert = connection.query(`INSERT INTO ${qualifiedTable()} VALUES(?, ?, ?)`, [1, 'čas', 1])

    await expect(insert).rejects.toThrow('"č" (U+010D) does not exist in windows-1252')
  })

  it('hands the connection string to the driver in windows-1252', async () => {
    const settings = `ConnSettings={SET client_encoding TO 'WIN1252';SET test.name TO 'zürich'}`
    const named = await connect({
      ...windows1252Options(),
      connectionString: `${windows1252Connection};${settings}`,
    })

    const rows = await named.query<Row>(`SELECT current_setting('test.name') AS NAME`)

    expect(firstRow(rows)).toEqual({ NAME: 'zürich' })
    await named.close()
  })

  it('reads the default value of a column', async () => {
    await connection.beginTransaction()
    await connection.query(`CREATE TABLE ${schema()}.places (city VARCHAR(20) DEFAULT U&'Z\\00FCrich')`)

    const columns = await connection.columns<Row>(null, schema(), 'places', null)
    await connection.rollback()

    expect(firstRow(columns).COLUMN_DEF).toContain('Zürich')
  })

  it('hands the encoding to the connections of a pool', async () => {
    const connections = await pool({ ...windows1252Options(), initialSize: 1 })

    const rows = await connections.query<Row>(`SELECT U&'\\00FC' AS LETTER`)

    expect(firstRow(rows)).toEqual({ LETTER: 'ü' })
    await connections.close()
  })
})

describe('the encoding option', () => {
  it('is rejected with the names it can have', async () => {
    const encoding = 'windows-1525' as TextEncoding

    await expect(connect({ connectionString: 'DSN=unused', encoding })).rejects.toThrow(
      'The encoding "windows-1525" is not supported. Use utf-8, windows-1250 or windows-1252.',
    )
  })
})

function windows1252Options(): ConnectionParameters {
  return { connectionString: windows1252Connection ?? '', encoding: 'windows-1252' }
}
