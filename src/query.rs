//! Running statements and collecting result sets.
//!
//! Rows are read one at a time with `SQLGetData` rather than through a bound
//! block-fetch buffer. That is the most portable path ODBC offers — it needs no
//! `SQL_ATTR_ROW_ARRAY_SIZE` support and no row-status array — which matters
//! because the drivers this addon exists for are the ones that reject those.

use crate::encoding::TextEncoding;
use crate::error::{OdbcFailure, OdbcResult, or_placeholder};
use crate::value::{CellValue, ColumnInfo, ResultSet, data_type_name};
use odbc_api::handles::{Statement as _, StatementRef};
use odbc_api::parameter::{InputParameter, VarCharBox};
use odbc_api::{Cursor, CursorRow, IntoParameter, Nullability, Nullable, Pod, ResultSetMetadata};

#[derive(Debug, Clone, PartialEq)]
pub enum Parameter {
    Null,
    Text(String),
    Number(f64),
    BigInt(i64),
    Boolean(bool),
    Binary(Vec<u8>),
}

/// Reads the rows, then the row count, which is why the cursor is consumed
/// here: `SQLRowCount` is only meaningful once the result set is done, and for
/// INSERT/UPDATE/DELETE there is no cursor at all.
pub fn collect(
    cursor: &mut impl Cursor,
    encoding: TextEncoding,
) -> OdbcResult<(Vec<ColumnInfo>, Vec<Vec<CellValue>>)> {
    let columns = describe(cursor, encoding)?;
    let rows = fetch_rows(cursor, &columns, encoding)?;
    Ok((columns, rows))
}

pub fn describe(
    cursor: &mut impl ResultSetMetadata,
    encoding: TextEncoding,
) -> OdbcResult<Vec<ColumnInfo>> {
    let count = cursor
        .num_result_cols()
        .map_err(|error| plain(error, "[odbc] Error reading the result set metadata"))?;

    (1..=count as u16)
        .map(|index| describe_column(cursor, index, encoding))
        .collect()
}

fn describe_column(
    cursor: &mut impl ResultSetMetadata,
    index: u16,
    encoding: TextEncoding,
) -> OdbcResult<ColumnInfo> {
    let name = column_name(cursor.as_stmt_ref(), index, encoding)?;
    let data_type = cursor
        .col_data_type(index)
        .map_err(|error| plain(error, "[odbc] Error reading a column type"))?;
    let nullable = cursor
        .col_nullability(index)
        .map(|nullability| nullability != Nullability::NoNulls)
        .unwrap_or(true);

    let code = data_type.data_type().0;
    Ok(ColumnInfo {
        name,
        data_type: code,
        data_type_name: data_type_name(code).to_owned(),
        column_size: column_size(cursor, index),
        decimal_digits: data_type.decimal_digits(),
        nullable,
    })
}

/// Read from the handle, because `ResultSetMetadata::col_name` panics when the name is not UTF-8.
fn column_name(
    mut statement: StatementRef<'_>,
    index: u16,
    encoding: TextEncoding,
) -> OdbcResult<String> {
    let mut name = Vec::with_capacity(256);
    statement
        .col_name(index, &mut name)
        .into_result(&statement)
        .map_err(|error| plain(error, "[odbc] Error reading a column name"))?;
    Ok(encoding.decode_name(&name))
}

/// The `ColumnSize` that `SQLDescribeCol` reports.
///
/// `odbc-api` folds this into its `DataType` and drops it for the fixed-width
/// types, and the descriptor field that would carry it is not populated by
/// every driver — psqlodbc reports precision 0 for `INTEGER`. Asking
/// `SQLDescribeCol` is what the C++ addon did and is what drivers implement.
fn column_size(cursor: &mut impl ResultSetMetadata, index: u16) -> u32 {
    let mut column_size: usize = 0;
    let return_code = unsafe {
        odbc_api::sys::SQLDescribeCol(
            cursor.as_stmt_ref().as_sys(),
            index,
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut column_size,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if return_code == odbc_api::sys::SqlReturn::ERROR {
        return 0;
    }
    column_size as u32
}

fn fetch_rows(
    cursor: &mut impl Cursor,
    columns: &[ColumnInfo],
    encoding: TextEncoding,
) -> OdbcResult<Vec<Vec<CellValue>>> {
    let mut rows = Vec::new();
    loop {
        let row = cursor
            .next_row()
            .map_err(|error| plain(error, "[odbc] Error fetching a row"))?;
        let Some(mut row) = row else { return Ok(rows) };

        let mut cells = Vec::with_capacity(columns.len());
        for (offset, column) in columns.iter().enumerate() {
            cells.push(read_cell(&mut row, offset as u16 + 1, column, encoding)?);
        }
        rows.push(cells);
    }
}

/// Columns are read left to right, which every driver supports; reading them
/// out of order would need `SQL_GD_ANY_ORDER`.
fn read_cell(
    row: &mut CursorRow<'_>,
    index: u16,
    column: &ColumnInfo,
    encoding: TextEncoding,
) -> OdbcResult<CellValue> {
    match column.data_type {
        SQL_BIGINT => read_number(row, index, CellValue::BigInt),
        SQL_TINYINT | SQL_SMALLINT | SQL_INTEGER => {
            read_number(row, index, |value: i32| CellValue::Number(value.into()))
        }
        SQL_REAL | SQL_FLOAT | SQL_DOUBLE => read_number(row, index, CellValue::Number),
        SQL_BINARY | SQL_VARBINARY | SQL_LONGVARBINARY => read_binary(row, index),
        SQL_WCHAR | SQL_WVARCHAR | SQL_WLONGVARCHAR if !encoding.is_utf8() => {
            read_wide_text(row, index)
        }
        _ => read_text(row, index, encoding),
    }
}

/// Decimals and numerics deliberately fall through to the text path: reading
/// them as a double is what loses precision the driver was willing to give.
fn read_number<T: Pod>(
    row: &mut CursorRow<'_>,
    index: u16,
    wrap: impl FnOnce(T) -> CellValue,
) -> OdbcResult<CellValue> {
    let mut value = Nullable::<T>::null();
    row.get_data(index, &mut value)
        .map_err(|error| plain(error, "[odbc] Error reading a column value"))?;
    Ok(value.into_opt().map(wrap).unwrap_or(CellValue::Null))
}

fn read_text(row: &mut CursorRow<'_>, index: u16, encoding: TextEncoding) -> OdbcResult<CellValue> {
    let mut buffer = Vec::new();
    let present = row
        .get_text(index, &mut buffer)
        .map_err(|error| plain(error, "[odbc] Error reading a column value"))?;
    if !present {
        return Ok(CellValue::Null);
    }
    Ok(CellValue::Text(encoding.decode(&buffer)))
}

/// A Unicode column can hold characters the connection's encoding cannot, so it is read in UTF-16.
fn read_wide_text(row: &mut CursorRow<'_>, index: u16) -> OdbcResult<CellValue> {
    let mut buffer = Vec::new();
    let present = row
        .get_wide_text(index, &mut buffer)
        .map_err(|error| plain(error, "[odbc] Error reading a column value"))?;
    if !present {
        return Ok(CellValue::Null);
    }
    Ok(CellValue::Text(String::from_utf16_lossy(&buffer)))
}

fn read_binary(row: &mut CursorRow<'_>, index: u16) -> OdbcResult<CellValue> {
    let mut buffer = Vec::new();
    let present = row
        .get_binary(index, &mut buffer)
        .map_err(|error| plain(error, "[odbc] Error reading a column value"))?;
    if !present {
        return Ok(CellValue::Null);
    }
    Ok(CellValue::Binary(buffer))
}

pub fn bind(
    parameters: &[Parameter],
    encoding: TextEncoding,
) -> OdbcResult<Vec<Box<dyn InputParameter>>> {
    parameters
        .iter()
        .map(|parameter| as_input_parameter(parameter, encoding))
        .collect()
}

fn as_input_parameter(
    parameter: &Parameter,
    encoding: TextEncoding,
) -> OdbcResult<Box<dyn InputParameter>> {
    Ok(match parameter {
        Parameter::Null => Box::new(None::<String>.into_parameter()),
        Parameter::Text(text) => as_text_parameter(text, encoding)?,
        Parameter::Number(value) => as_number_parameter(*value),
        Parameter::BigInt(value) => Box::new(*value),
        Parameter::Boolean(value) => Box::new(odbc_api::Bit(u8::from(*value))),
        Parameter::Binary(bytes) => Box::new(bytes.clone().into_parameter()),
    })
}

fn as_text_parameter(text: &str, encoding: TextEncoding) -> OdbcResult<Box<dyn InputParameter>> {
    if encoding.is_utf8() {
        return Ok(Box::new(text.to_owned().into_parameter()));
    }
    let bytes = encoding.encode(text)?.into_owned();
    Ok(Box::new(VarCharBox::from_vec(bytes)))
}

/// JavaScript has one number type; a driver does not. Ingres rejects a floating
/// point host variable where the grammar demands an integer, `LIMIT ?` being the
/// one this application hits, so a value that is exactly an integer is bound as
/// one.
fn as_number_parameter(value: f64) -> Box<dyn InputParameter> {
    match integral(value) {
        Some(integral) => as_integer_parameter(integral),
        None => Box::new(value),
    }
}

/// The narrowest integer that holds the value. Ingres accepts `SQL_INTEGER`
/// where it demands an integer but not `SQL_BIGINT`, which is what an `i64`
/// binds as, so anything that fits is bound as an `i32`.
fn as_integer_parameter(value: i64) -> Box<dyn InputParameter> {
    match i32::try_from(value) {
        Ok(narrow) => Box::new(narrow),
        Err(_) => Box::new(value),
    }
}

/// The value as an integer, when it is one exactly. Saturating casts make this
/// reject infinities and anything beyond `i64`, and `NaN` compares false.
fn integral(value: f64) -> Option<i64> {
    let candidate = value as i64;
    (candidate as f64 == value).then_some(candidate)
}

pub fn empty_result(sql: Option<String>, row_count: i64) -> ResultSet {
    ResultSet {
        columns: Vec::new(),
        rows: Vec::new(),
        row_count,
        statement: sql,
    }
}

pub fn plain(error: odbc_api::Error, message: &str) -> OdbcFailure {
    let mut failure = OdbcFailure::from_error(error, message);
    failure.errors = or_placeholder(std::mem::take(&mut failure.errors));
    failure
}

const SQL_INTEGER: i16 = 4;
const SQL_SMALLINT: i16 = 5;
const SQL_FLOAT: i16 = 6;
const SQL_REAL: i16 = 7;
const SQL_DOUBLE: i16 = 8;
const SQL_BIGINT: i16 = -5;
const SQL_TINYINT: i16 = -6;
const SQL_BINARY: i16 = -2;
const SQL_VARBINARY: i16 = -3;
const SQL_LONGVARBINARY: i16 = -4;
const SQL_WCHAR: i16 = -8;
const SQL_WVARCHAR: i16 = -9;
const SQL_WLONGVARCHAR: i16 = -10;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_one_parameter_per_value() {
        let parameters = vec![
            Parameter::Null,
            Parameter::Text("a".to_owned()),
            Parameter::BigInt(7),
        ];
        assert_eq!(bind(&parameters, TextEncoding::default()).unwrap().len(), 3);
    }

    #[test]
    fn binds_a_whole_number_as_an_integer() {
        assert_eq!(integral(42.0), Some(42));
        assert_eq!(integral(-1.0), Some(-1));
        assert_eq!(integral(0.0), Some(0));
    }

    #[test]
    fn binds_a_fractional_number_as_a_double() {
        assert_eq!(integral(1.5), None);
        assert_eq!(integral(f64::MIN_POSITIVE), None);
    }

    /// A saturating cast would otherwise report i64::MAX for all of these.
    #[test]
    fn binds_a_number_no_integer_can_hold_as_a_double() {
        assert_eq!(integral(f64::INFINITY), None);
        assert_eq!(integral(f64::NEG_INFINITY), None);
        assert_eq!(integral(f64::NAN), None);
        assert_eq!(integral(1e30), None);
    }

    /// Ingres takes SQL_INTEGER where it demands an integer, but not SQL_BIGINT.
    #[test]
    fn narrows_an_integer_that_fits() {
        assert_eq!(i32::try_from(integral(42.0).unwrap()), Ok(42));
        assert_eq!(
            i32::try_from(integral(-2147483648.0).unwrap()),
            Ok(i32::MIN)
        );
    }

    #[test]
    fn keeps_an_integer_too_large_to_narrow() {
        assert!(i32::try_from(integral(2f64.powi(40)).unwrap()).is_err());
    }

    #[test]
    fn binds_nothing_for_an_empty_list() {
        assert!(bind(&[], TextEncoding::default()).unwrap().is_empty());
    }

    #[test]
    fn reports_the_row_count_of_a_statement_with_no_result_set() {
        let result = empty_result(Some("DELETE FROM t".to_owned()), 3);
        assert_eq!(result.row_count, 3);
        assert!(result.rows.is_empty());
        assert!(result.columns.is_empty());
    }
}
