# Changelog

All notable changes to this project will be documented in this file.

## [3.1.1] - 2026-12-29

### Fixed

- A lost connection could leave `close()` and later queries on it waiting forever. They are answered
  now.

## [3.1.0] - 2026-12-28

### Added

- `encoding` on `connect` and `pool`, for drivers that exchange text in a character set other than
  UTF-8. Ingres loses characters unless its client runs in the character set of the server; the
  README has the details. It applies to the connection string as well, so the name of a database can
  have an umlaut.

### Fixed

- Closing a pool also closes the connections it is still opening, and those returned to it later. A
  request made after that is rejected.

## [3.0.0] - 2026-12-27

First stable release of the Rust addon, which replaces the C++ one of 2.x. It needs Node 24 and
removes parts of the 2.x API, such as callbacks, cursors and `callProcedure`; the entries of the
alphas below list everything that changed since 2.7.1.

### Fixed

- `error.odbcErrors` has every diagnostic record of a failed statement again, with its full message.
  The alphas returned only the first record, and PostgreSQL messages were cut to 511 characters, so
  a lost connection that the driver reports in a later record went unnoticed.

### Known issues

- The process can crash when it exits while a connection is still being opened. Seen with
  PostgreSQL only.
- A failed `statement.prepare` still reports only the first diagnostic record.

## [3.0.0-rustalpha.7] - 2026-12-26

### Security

- `napi` moves from 3.12.1 to 3.18.0, past five high-severity advisories: GHSA-3hv5-cch8-c72w,
  GHSA-7qh9-r57w-m46c, GHSA-f334-75xc-qxv3, GHSA-hwjc-hcp6-3fhx and GHSA-rhpj-pggq-896v. The addon
  uses none of the affected APIs, but the old version was compiled in and listed in `Cargo.lock`.
- `rustix` moves past RUSTSEC-2026-0486.

### Changed

- `odbc-api` moves from 29 to 30, which closes a soundness hole in how statements keep their
  connection alive. All other dependencies are updated as well.

## [3.0.0-rustalpha.6] - 2026-08-19

### Added

- `shrink` closes connections nobody has used, which it never did before: it was assigned in the
  constructor and read nowhere, in 2.x as well, so the pool only ever grew. `minSize` (default 1)
  and `shrinkIntervalMs` (default 40s) tune it.

### Fixed

- `maxSize` is reached exactly. The pool grew only when a whole `incrementSize` fit, so any
  `maxSize` that was not a multiple of it was never reached and callers waited on connections
  nobody would open.

### Removed

- `connectionTimeout`. The value was carried into the addon and then ignored, so it silently did
  nothing; `loginTimeout` still works.

## [3.0.0-rustalpha.5] - 2026-08-19

### Changed

- The pool hands out connections in rotation. It took and returned them at the same end, so a
  caller holding one connection at a time reused it forever while the rest of the pool sat idle
  until the network dropped it, which a health probe turns into a pod that reports itself ready
  with one working connection and nine dead ones.

## [3.0.0-rustalpha.4] - 2026-08-19

### Fixed

- Whole numbers are bound as `SQL_INTEGER` rather than `SQL_BIGINT` when they fit. Ingres rejects
  a `SQL_BIGINT` host variable where its grammar demands an integer, so `LIMIT ?` still failed in
  `rustalpha.3`, which only stopped binding whole numbers as doubles.

## [3.0.0-rustalpha.3] - 2026-08-19

### Fixed

- Whole numbers are bound as integers rather than doubles. JavaScript has one number type and the
  2.x addon chose per value; the port always chose double, which Ingres rejects wherever its
  grammar demands an integer, such as `LIMIT ?`.
- BigInt parameters. They were coerced to a number first, which is a TypeError in JavaScript, so
  every BigInt parameter threw.

## [3.0.0-rustalpha.2] - 2026-08-19

### Added

- Prebuilt binaries for `darwin-arm64` and `win32-x64` alongside `linux-x64`, each built and
  loaded on its own runner. `rustalpha.1` shipped Linux only, which meant the package could not
  be imported at all on a developer machine.

### Fixed

- Windows builds. The catalog functions passed UTF-16 restrictions to the narrow `SQLTables` and
  `SQLColumns`, which take UTF-8; Windows now calls the wide entry points.
- `Connection` and `Statement` are interfaces rather than classes. A class with private fields is
  nominally typed, so a complete test double could not stand in for one.

## [3.0.0-rustalpha.1] - 2026-08-19

First alpha of the Rust addon. Published under the `alpha` dist-tag.

### Changed

- Native addon rewritten in Rust

### Added

- `initialStatements` pool option, running SQL on each new connection before it is handed out
- TypeScript sources, shipped as ESM with an `exports` map and generated declarations

### Removed

- **The callback API.** Every asynchronous method returns a Promise; Node 24 is the minimum
- `dotenv` from the test dependencies, replaced by Node's own `process.loadEnvFile`
- `eslint`, `@eslint/js`, `@stylistic/eslint-plugin` and `globals`, replaced by `oxlint` and `oxfmt`
- `mocha`, replaced by `vitest`
- `Connection.setIsolationLevel` — use `initialStatements` with `SET SESSION ISOLATION LEVEL <level>`
- `Cursor` API (`connection.query`/`statement.execute` no longer accept `cursor` or `fetchSize` options and never return a `Cursor`)
- `connection.callProcedure`
- `connection.primaryKeys`
- `connection.foreignKeys`
- `connection.cancel`
- `connection.getUsername`
- `connection.autocommit` getter
- `statement.cancel`
- `timeout` and `initialBufferSize` query options
- The CommonJS build. Node can `require()` an ES module graph, so `require('@lukaselmer/odbc')` still works
- `node-gyp-build`, the last runtime dependency; the addon is now loaded directly

## [2.7.1] - 2026-08-13

### Fixed

- Fixed a crash of the whole Node process when a driver reports a failure. Diagnostic records were
  read without checking the return code of `SQLGetDiagRec` first, which made the addon act on
  uninitialised memory and either write into a released buffer or compute a negative allocation
  size. The Ingres/Actian driver hit this on any statement with a SQL syntax error.
- Fixed fabricated `<No error information available>` entries in `error.odbcErrors`. The number of
  diagnostic records reported by `SQL_DIAG_NUMBER` is no longer trusted; records are read until the
  driver reports that there are no more.
- Fixed long error messages being truncated and split across several `odbcErrors` entries.
- Fixed `error.odbcErrors` being empty when diagnostic information could not be retrieved, which
  turned the original failure into a `TypeError` for callers reading `odbcErrors[0]`.
- Fixed a use-after-free that corrupted the heap: bound column buffers were released without
  unbinding them from the statement, so the driver kept writing into freed memory. This affected
  `callProcedure` and cursors, and usually surfaced as an unrelated crash later on.
- Fixed an unterminated error string in UNICODE builds, and a possible overflow when a driver
  returns a SQLSTATE longer than five characters.
- Fixed a leak of the diagnostic record array.

## [2.7.0]

### Changed

- Replaced `@mapbox/node-pre-gyp` with `prebuildify` + `node-gyp-build` for native addon distribution
- Prebuilt binaries are now bundled directly in the npm package instead of downloaded from GitHub Releases at install time
- Removed Windows-specific `node-pre-gyp` workaround
- Drastically reduced runtime dependencies (~20 transitive packages → 2)

## [2.5.0] - 2026-03-06

### Changed

- Forked from `odbc` and published as `@lukaselmer/odbc` to include merged but unreleased changes
- Updated binary hosting to `lukaselmer/node-odbc` GitHub Releases

## [2.4.7] - 2023-01-26

### Fixed

- Fixed static cursor declaration causeing performance degredatio
- Fixed a memory leak with certain long binary and character types

## [2.4.6] - 2022-09-22

### Fixed

- Fixed TypeScript definition error preventing compilation

## [2.4.5] - 2022-09-12

### Added

- `primaryKeys` instance function on `Connection` to call ODBC SQLPrimaryKeys function
- `foreignKeys` instance function on `Connection` to call ODBC SQLForeignKeys function
- Binaries added for all supported N-API versions for all GitHub Actions runners

### Fixed

- Fixed VARCHAR(MAX) fields creating 0-sized buffers (MSSQL)
- Fixed various TypeScript type definitions

## [2.4.4] - 2022-04-26

### Fixed

- Fixed application crashing when `callProcedure` was given the wrong procedure name or number of parameters
- Fixed TypeScript definition for Connection's `tables` function

### Added

- `binding.gyp` path for OS400 (IBM i)

## [2.4.3] - 2022-03-31

### Fixed

- Updated dependencies for security fixes
- Fixed generation of `callProcedure` sql string when `UNICODE` is defined

## [2.4.2] - 2022-02-07

### Added

- `binding.gyp` build instructions for MacOS
- `Statement`'s `.execute` function can now return a `Cursor` when the correct queryOption is passed

### Fixed

- `Statement` and `Cursor` should now better handle freeing memory
- `Connection`'s `.callProcedure` should now work on Windows with `UNICODE` defined
- Fixed up TypeScript definitions

## [2.4.1] - 2021-10-19

### Added

- Simple binding path allows driver's that don't implement block fetch and column-wise binding to still be able to fetch results
- Allow pool.query() to use query options

### Fixed

- Update timeout definitions in README.md
- Fixed multiple memory leaks
- Fixed multiple segfaults

## [2.4.0] - 2021-07-06

### Added

- NEW Cursor class that is returned when new `cursor` query option is set to `true`. Cursor allows users to fetch partial result sets through calling `fetch`
- NEW `timeout` query property allows users to define the number of seconds to wait for execution before returning to the application
- NEW `initialBufferSize` query property property allows users to define the size of a buffer for SQL_LONG data types before resizing
- Tests for multiple DBMSs added
- Support for FreeBSD build

### Fixed

- Connection generation in pools is now more efficient and doesn't block queries
- Retrieving binary data
- Improved TypeScript definitions
- BIGINT fields are now bound by default correctly
- Fixed multiple memory leaks
- Fixed multiple uncaught errors
- Dozens of minor fixes (see GitHub issues)

### Changed

- SQL_LONG* fields now use SQLGetData ODBC function, greatly increasing performance
- Connection options can now be passed through to pool connections
- Debugging no longer done through `DEBUG` define, but through existing connection manager facilities
- Updated dependencies

## [2.3.6] - 2021-02-19

- Emergency version to fix a push made to `npm` in error.

## [2.3.5] - 2020-09-14

### Fixed

- Fixed multiple connections being created after `pool.query()` is called.

## [2.3.4] - 2020-08-09

### Fixed

- Fixed bug when UNICODE is defined where statement in result object and column name properties wouldn't encode correctly
- Update package-lock.json with vulnerability fixes

## [2.3.3] - 2020-07-31

### Fixed

- Fixed bug when UNICODE is defined where error message, error state, and column names wouldn't encode correctly

## [2.3.2] - 2020-07-28

### Fixed

- Fixed bug with REAL, DECIMAL, and NUMERIC fields ocassionaly returning incorrect results

### Changed

- Windows binaries are now built with `UNICODE` defined by default (like in 1.x)

### Added

- `columns` array on result set now includes `columnSize`, `decimalDigits`, and `nullable` data from `SQLDescribeCol`

## [2.3.1] - 2020-07-24

### Fixed

- Fixed bug with `callProcedure` on big-endian systems

## [2.3.0] - 2020-05-21

### Added

- `node-pre-gyp` added to dependencies to download pre-built binaries
- TypeScript definitions added for all functions and objects

### Changed

- Refactored how column values are bound (now bound to correct C type)

### Fixed

- Promises no longer overwrite `odbcErrors` object on Errors
- Parameters can now correctly be classified as integers or doubles
- Multi-byte UTF-8 strings are now returned correctly

## [2.2.2] - 2019-10-27

### Fixed

- Fixed SQL_DECIMAL, SQL_REAL, and SQL_NUMERIC losing precision

## [2.2.1] - 2019-09-13

### Fixed

- pool.query() now closes the connections after query
- Closing queries rapidly no longer causes segfaults

## [2.2.0] - 2019-08-28

### Added

- Added `CHANGELONG.md`
- Added Connection function `.setIsolationLevel(level, callback?)`

### Changed

- Refactored how parameters are stored and returned

### Fixed

- SQL_NO_TOTAL should no longer return error on queries
- connection.close() is now more stable

## [2.1.3] - 2019-08-16

### Changed

- Created much more rebust DEBUG messages

## [2.1.2] - 2019-08-08

### Added

- Added support for `SQL_TINYINT`

## [2.1.1] - 2019-08-05

### Changed

- Upgraded `lodash` from version 4.17.11 to 4.17.15

## [2.1.0] - 2019-08-02

### Added

- Added support for JavaScript BigInt binding to `SQL_BIGINT`

## [2.0.0-4] - 2019-06-26

### Changed

- Removed a debug message

## [2.0.0-3] - 2019-06-13

### Changed

- Fixed errors in `.callProcedure()`

## [2.0.0-2] - 2019-06-11

### Changed

- Fixed Windows compilation issues

## [2.0.0-1] - 2019-06-10

### Changed

- Fixed dependency issue with `async` package

## [2.0.0] - 2019-06-10

### Added

- **COMPLETE REWRITE OF THE PACKAGE**
