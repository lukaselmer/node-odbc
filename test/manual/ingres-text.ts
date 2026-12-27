// Checks on a real Ingres that text survives a load and a save, which PostgreSQL cannot show: the
// losses happen in Actian's client library.
//
//   SMOKE_CONNECTION_STRING='DSN=…' node test/manual/ingres-text.ts
//
// The client has to run in the character set of the server (II_CHARSETxx=WIN1252), so that Ingres
// converts nothing. Works in a session temporary table, so it leaves nothing behind.

import assert from 'node:assert/strict'
import { connect } from '../../lib/index.ts'
import type { Connection } from '../../lib/index.ts'

const connectionString = process.env.SMOKE_CONNECTION_STRING ?? ''
if (!connectionString) {
  console.error('Set SMOKE_CONNECTION_STRING, e.g. DSN=your_ingres_dsn')
  process.exit(1)
}

const table = 'session.ingrestext'
const columnLength = 16
const ok = (message: string): void => console.log('  ✓', message)

await check({ encoding: 'windows-1252', sample: 'Zürich Bäretswil', foreign: 'č' })
await check({ encoding: 'windows-1250', sample: 'Žilina Čadca ťŹü', foreign: 'è' })

interface CodePage {
  encoding: string
  /** Fills the column, with letters this code page has. */
  sample: string
  /** A letter only the other code page has. */
  foreign: string
}

async function check(codePage: CodePage): Promise<void> {
  console.log(codePage.encoding)
  const connection = await connect({ connectionString, encoding: codePage.encoding })
  try {
    await createTable(connection)
    await keepsEveryByte(connection)
    await fillsColumns(connection)
    await findsByParameter(connection, codePage)
    await readsLongTexts(connection)
    await readsUnicodeColumns(connection, codePage)
    await rejectsForeignLetters(connection, codePage)
  } finally {
    await connection.close()
  }
}

async function createTable(connection: Connection): Promise<void> {
  await connection.query(
    `DECLARE GLOBAL TEMPORARY TABLE ${table} (id INTEGER, v VARCHAR(${columnLength}),
     c CHAR(${columnLength}), w VARCHAR(8000), l LONG VARCHAR, n NVARCHAR(${columnLength}))
     ON COMMIT PRESERVE ROWS WITH NORECOVERY`,
  )
}

/** Including the bytes the code page leaves undefined, as other tools may have stored them. */
async function keepsEveryByte(connection: Connection): Promise<void> {
  const bytes = Buffer.from(Array.from({ length: 255 }, (_, index) => index + 1))
  const stored = bytes.toString('hex').toUpperCase()
  await connection.query(`INSERT INTO ${table} (id, w) VALUES (1, VARCHAR(X'${stored}'))`)

  const [loaded] = await connection.query<{ w: string }>(`SELECT w FROM ${table}`)
  await connection.query(`UPDATE ${table} SET w = ?`, [loaded?.w ?? null])
  const [saved] = await connection.query<{ h: string }>(`SELECT HEX(w) AS h FROM ${table}`)

  assert.equal(loaded?.w.length, 255)
  assert.equal(saved?.h, stored)
  ok('a load and a save keep every byte')
}

async function fillsColumns(connection: Connection): Promise<void> {
  await connection.query(`DELETE FROM ${table}`)
  for (let length = 0; length <= columnLength; length += 1) {
    const text = 'ä'.repeat(length)
    await connection.query(`INSERT INTO ${table} (id, v, c) VALUES (?, ?, ?)`, [length, text, text])
    const rows = await connection.query(`SELECT v, c, LENGTH(v) AS stored FROM ${table} WHERE id = ?`, [
      length,
    ])
    assert.deepEqual(rows[0], { v: text, c: text.padEnd(columnLength), stored: length })
  }
  await connection.query(`INSERT INTO ${table} (id, v, c) VALUES (99, ?, ?)`, [null, null])
  const nulls = await connection.query(`SELECT v, c FROM ${table} WHERE id = 99`)
  assert.deepEqual(nulls[0], { v: null, c: null })
  ok('umlauts at every length, in VARCHAR and CHAR, and NULL')
}

async function findsByParameter(connection: Connection, { sample }: CodePage): Promise<void> {
  await connection.query(`DELETE FROM ${table}`)
  await connection.query(`INSERT INTO ${table} (id, v, c) VALUES (1, ?, ?)`, [sample, sample])

  const statement = await connection.createStatement()
  await statement.prepare(`SELECT v, c FROM ${table} WHERE v = ? AND c LIKE ?`)
  await statement.bind([sample, `%${sample.slice(1)}`])
  const prepared = await statement.execute()
  await statement.close()
  assert.deepEqual([...prepared], [{ v: sample, c: sample }])

  const literal = await connection.query(`SELECT v AS "größe" FROM ${table} WHERE v = '${sample}'`)
  assert.deepEqual([...literal], [{ größe: sample }])
  ok('parameters, literals and column names')
}

/** The long one is doubled by Ingres, which takes at most 32000 bytes in a parameter. */
async function readsLongTexts(connection: Connection): Promise<void> {
  const wide = 'aä'.repeat(4000)
  const long = 'öü '.repeat(10_000)
  await connection.query(`DELETE FROM ${table}`)
  await connection.query(`INSERT INTO ${table} (id, w, l) VALUES (1, ?, ?)`, [wide, long])
  await connection.query(`INSERT INTO ${table} (id, w, l) SELECT 2, w, l + l FROM ${table}`)

  const rows = await connection.query<{ w: string; l: string }>(`SELECT w, l FROM ${table} ORDER BY id`)

  assert.ok(rows.every(({ w }) => w === wide))
  assert.ok(rows[0]?.l === long)
  assert.ok(rows[1]?.l === long + long)
  ok('8000 characters in a VARCHAR, 60000 in a LONG VARCHAR')
}

async function readsUnicodeColumns(connection: Connection, { foreign }: CodePage): Promise<void> {
  const escaped = `\\${foreign.codePointAt(0)?.toString(16).padStart(4, '0')}`
  await connection.query(`DELETE FROM ${table}`)
  await connection.query(`INSERT INTO ${table} (id, n) VALUES (1, U&'${escaped}\\00fc')`)

  const rows = await connection.query(`SELECT n FROM ${table}`)

  assert.deepEqual([...rows], [{ n: `${foreign}ü` }])
  ok('a letter of another code page in an NVARCHAR')
}

async function rejectsForeignLetters(connection: Connection, codePage: CodePage): Promise<void> {
  await connection.query(`DELETE FROM ${table}`)

  await assert.rejects(
    connection.query(`INSERT INTO ${table} (id, v) VALUES (1, ?)`, [codePage.foreign]),
    new RegExp(`"${codePage.foreign}" .* does not exist in ${codePage.encoding}`, 'u'),
  )

  assert.equal((await connection.query(`SELECT id FROM ${table}`)).length, 0)
  ok('rejects a letter the code page does not have')
}
