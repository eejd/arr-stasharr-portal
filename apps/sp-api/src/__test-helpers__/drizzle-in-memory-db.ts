/**
 * In-memory Drizzle DB mock for unit tests.
 * Evaluates Drizzle SQL expression objects against plain Row objects.
 */

export type Row = Record<string, unknown>;
export type Store = Map<string, Row>;

const SYM_NAME = Symbol.for('drizzle:Name');

// ── SQL chunk type helpers ────────────────────────────────────────────────────

function isStringChunk(c: unknown): boolean {
  return (
    typeof c === 'object' &&
    c !== null &&
    (c as { constructor?: { name: string } }).constructor?.name === 'StringChunk'
  );
}

function isColumn(c: unknown): boolean {
  if (typeof c !== 'object' || c === null) return false;
  const name = (c as { constructor?: { name: string } }).constructor?.name ?? '';
  return name.startsWith('Pg') && 'name' in (c as object) && 'table' in (c as object);
}

function isNestedSql(c: unknown): boolean {
  return (
    typeof c === 'object' &&
    c !== null &&
    !Array.isArray(c) &&
    'queryChunks' in (c as object) &&
    !isColumn(c)
  );
}

function strChunkValue(c: unknown): string {
  return ((c as { value: string[] }).value ?? []).join('');
}

function colName(c: unknown): string {
  return (c as { name: string }).name;
}

// Drizzle wraps literal values in Param objects: { value: primitive|Date, encoder, brand }.
// A literal chunk is anything that is not a StringChunk, Column, nested SQL, or Array —
// including plain primitives AND Param wrapper objects.
function isLiteralChunk(c: unknown): boolean {
  if (isStringChunk(c) || isColumn(c) || isNestedSql(c) || Array.isArray(c)) return false;
  if (c === null) return true;
  if (c instanceof Date) return true;
  const type = typeof c;
  if (type === 'string' || type === 'number' || type === 'boolean') return true;
  // Drizzle Param: { value: ..., encoder: ..., brand: ... }
  if (type === 'object' && c !== null && 'value' in (c as object)) return true;
  return false;
}

function literalValue(c: unknown): unknown {
  // Unwrap Drizzle Param objects
  if (c != null && typeof c === 'object' && 'value' in (c as object)) {
    return (c as { value: unknown }).value;
  }
  return c;
}

// Coerce a chunk value to Date for temporal comparisons.
// Drizzle serialises Date params as ISO strings inside queryChunks.
// Only attempt coercion for strings that resemble ISO 8601 timestamps or date strings
// (e.g. "2026-03-24" or "2026-03-24T00:00:00.000Z"). Plain strings like "scene-1"
// or "STASHDB" must never be coerced — V8's Date parser is extremely permissive and
// will parse strings such as "custom-1" or "built-in-1" as valid dates by extracting
// the trailing digit, producing false equality matches in evalWhere.
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;
function coerceDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === 'string' && ISO_DATE_RE.test(v)) {
    const d = new Date(v);
    if (!isNaN(d.getTime())) return d;
  }
  return null;
}

function tableNameOf(table: unknown): string {
  return (table as Record<symbol, string>)[SYM_NAME] ?? '';
}

// Unique string key for a table reference, used in joinSources maps.
function tableKey(tableRef: object): string {
  return (tableRef as Record<symbol, string>)[SYM_NAME] ?? tableRef.constructor?.name ?? 'unknown';
}

// ── Core SQL evaluator ────────────────────────────────────────────────────────

// joinSources: optional map from String(tableRef) → original source row for that table.
// When provided, column lookups use the source row for the column's own table,
// avoiding field-name collisions when multiple joined tables share column names (e.g. "id").
export function evalWhere(expr: unknown, row: Row, joinSources?: Record<string, Row>): boolean {
  if (expr == null) return true;
  if (typeof expr !== 'object') return true;
  const e = expr as { queryChunks?: unknown[] };
  const chunks = e.queryChunks ?? [];
  if (chunks.length === 0) return true;

  const strVals = chunks.filter(isStringChunk).map(strChunkValue);
  // Do NOT trim: surrounding spaces are needed to match operators like ' = ', ' <= ', ' in '.
  const combinedStr = strVals.join('').toLowerCase();

  // and / or grouping: starts with '(' chunk
  if (strVals.some((s) => s.trim() === '(')) {
    const inner = chunks.find(isNestedSql);
    if (!inner) return true;
    const innerChunks = (inner as { queryChunks: unknown[] }).queryChunks;
    // find separator strings
    const sepIdx = innerChunks.findIndex(
      (c) => isStringChunk(c) && ['and', 'or'].includes(strChunkValue(c).trim().toLowerCase()),
    );
    if (sepIdx < 0) {
      // single nested expression (e.g., not())
      return evalWhere(inner, row, joinSources);
    }
    const sep = strChunkValue(innerChunks[sepIdx]).trim().toLowerCase();
    const subExprs: unknown[] = [];
    let cur: unknown[] = [];
    for (const c of innerChunks) {
      if (isStringChunk(c) && strChunkValue(c).trim().toLowerCase() === sep) {
        subExprs.push({ queryChunks: cur });
        cur = [];
      } else {
        cur.push(c);
      }
    }
    if (cur.length > 0) subExprs.push({ queryChunks: cur });

    if (sep === 'and') {
      return subExprs.every((e) => evalWhere(e, row, joinSources));
    } else {
      return subExprs.some((e) => evalWhere(e, row, joinSources));
    }
  }

  // Single nested expression (no parens wrapping)
  const nested = chunks.find(isNestedSql);
  if (nested && !chunks.some(isColumn)) {
    return evalWhere(nested, row, joinSources);
  }

  // Leaf expression: find the column(s)
  const allCols = chunks.filter(isColumn);
  const col = allCols[0];
  if (!col) return true;

  // Resolve the row value for a column, using joinSources if available
  function resolveCol(c: unknown): unknown {
    if (joinSources) {
      const tableRef = (c as { table?: object }).table;
      if (tableRef) {
        const sourceRow = joinSources[tableKey(tableRef)];
        if (sourceRow !== undefined) return sourceRow[colName(c)];
      }
    }
    return row[colName(c)];
  }

  const field = colName(col);
  const rowVal = joinSources ? resolveCol(col) : row[field];

  if (combinedStr.includes('is null')) return rowVal === null || rowVal === undefined;
  if (combinedStr.includes('is not null')) return rowVal !== null && rowVal !== undefined;

  // Column-to-column comparison (e.g., eq(table1.col, table2.col) for JOINs)
  if (allCols.length >= 2) {
    const col2 = allCols[1];
    const rowVal2 = joinSources ? resolveCol(col2) : row[colName(col2)];
    if (combinedStr.includes(' = ')) return rowVal === rowVal2;
    if (combinedStr.includes(' <> ') || combinedStr.includes(' != ')) return rowVal !== rowVal2;
    return true;
  }

  const literalChunk = chunks.find(isLiteralChunk);
  const arr = chunks.find((c) => Array.isArray(c));

  const pval = literalChunk !== undefined ? literalValue(literalChunk) : undefined;

  if (combinedStr.includes(' = ')) {
    // Date columns store Date objects; params arrive as ISO strings
    const rowDate = coerceDate(rowVal);
    const pDate = coerceDate(pval);
    if (rowDate && pDate) return rowDate.getTime() === pDate.getTime();
    return rowVal === pval;
  }
  if (combinedStr.includes(' <> ') || combinedStr.includes(' != ')) {
    const rowDate = coerceDate(rowVal);
    const pDate = coerceDate(pval);
    if (rowDate && pDate) return rowDate.getTime() !== pDate.getTime();
    return rowVal !== pval;
  }

  if (combinedStr.includes(' <= ')) {
    const rowDate = coerceDate(rowVal);
    const pDate = coerceDate(pval);
    if (rowDate && pDate) return rowDate.getTime() <= pDate.getTime();
    return rowVal !== null && rowVal !== undefined && (rowVal as number) <= (pval as number);
  }
  if (combinedStr.includes(' < ')) {
    const rowDate = coerceDate(rowVal);
    const pDate = coerceDate(pval);
    if (rowDate && pDate) return rowDate.getTime() < pDate.getTime();
    return rowVal !== null && rowVal !== undefined && (rowVal as number) < (pval as number);
  }
  if (combinedStr.includes(' >= ')) {
    const rowDate = coerceDate(rowVal);
    const pDate = coerceDate(pval);
    if (rowDate && pDate) return rowDate.getTime() >= pDate.getTime();
    return rowVal !== null && rowVal !== undefined && (rowVal as number) >= (pval as number);
  }
  if (combinedStr.includes(' > ')) {
    const rowDate = coerceDate(rowVal);
    const pDate = coerceDate(pval);
    if (rowDate && pDate) return rowDate.getTime() > pDate.getTime();
    return rowVal !== null && rowVal !== undefined && (rowVal as number) > (pval as number);
  }

  if (Array.isArray(arr)) {
    // Array elements may be Param-wrapped — unwrap to primitive values for comparison.
    const vals = (arr as unknown[]).map((item) =>
      item != null && typeof item === 'object' && 'value' in (item as object)
        ? (item as { value: unknown }).value
        : item,
    );
    if (combinedStr.includes(' not in ')) {
      return rowVal !== null && rowVal !== undefined && !vals.includes(rowVal);
    }
    if (combinedStr.includes(' in ')) return vals.includes(rowVal);
  }

  // ilike: case-insensitive LIKE for string columns
  if (combinedStr.includes(' ilike ')) {
    if (rowVal === null || rowVal === undefined) return false;
    const pattern = literalValue(literalChunk);
    if (typeof pattern !== 'string') return true;
    // Convert SQL LIKE pattern to JS regex: % → .*, _ → .
    const regexStr = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
    return new RegExp(`^${regexStr}$`, 'i').test(String(rowVal));
  }

  // arrayContains (col @> array): all elements in the param array must be in rowVal
  if (combinedStr.includes(' @> ')) {
    if (!Array.isArray(rowVal)) return false;
    // The right side is a nested SQL with a Param chunk containing the array
    const nestedSqlChunk = chunks.find(isNestedSql);
    if (!nestedSqlChunk) return true;
    const paramChunk = (nestedSqlChunk as { queryChunks: unknown[] }).queryChunks.find(isLiteralChunk);
    const paramVal = paramChunk !== undefined ? literalValue(paramChunk) : undefined;
    const required = Array.isArray(paramVal) ? paramVal : [paramVal];
    return required.every((v) => (rowVal as unknown[]).includes(v));
  }

  // arrayOverlaps (col && array): at least one element in the param array must be in rowVal
  if (combinedStr.includes(' && ')) {
    if (!Array.isArray(rowVal)) return false;
    const nestedSqlChunk = chunks.find(isNestedSql);
    if (!nestedSqlChunk) return true;
    const paramChunk = (nestedSqlChunk as { queryChunks: unknown[] }).queryChunks.find(isLiteralChunk);
    const paramVal = paramChunk !== undefined ? literalValue(paramChunk) : undefined;
    const candidates = Array.isArray(paramVal) ? paramVal : [paramVal];
    return candidates.some((v) => (rowVal as unknown[]).includes(v));
  }

  return true;
}

// Evaluates sql`col + delta` increment expressions used in summary updates
export function evalSqlValue(sqlExpr: unknown, row: Row, fieldName: string): unknown {
  if (sqlExpr == null) return sqlExpr;
  if (typeof sqlExpr !== 'object') return sqlExpr;
  const e = sqlExpr as { queryChunks?: unknown[] };
  const chunks = e.queryChunks ?? [];
  if (chunks.length === 0) return row[fieldName];

  const strs = chunks.filter(isStringChunk).map(strChunkValue).join('').trim();
  if (strs === '+' || strs.includes('+')) {
    const literalChunk = chunks.find(isLiteralChunk);
    if (literalChunk !== undefined) {
      const current = Number(row[fieldName] ?? 0);
      const delta = Number(literalValue(literalChunk) ?? 0);
      return current + delta;
    }
  }
  return row[fieldName];
}

// ── Sort helper ───────────────────────────────────────────────────────────────

type OrderByExpr = { queryChunks?: unknown[]; _?: { name: string } };

function orderByFieldAndDir(expr: OrderByExpr): { field: string; dir: 'asc' | 'desc' } | null {
  const chunks = expr.queryChunks ?? [];
  const col = chunks.find(isColumn);
  const strs = chunks.filter(isStringChunk).map(strChunkValue).join('').trim().toLowerCase();
  if (!col) return null;
  return { field: colName(col), dir: strs.includes('desc') ? 'desc' : 'asc' };
}

function applyOrderBy(rows: Row[], orderBys: unknown[]): Row[] {
  if (orderBys.length === 0) return rows;
  return [...rows].sort((a, b) => {
    for (const ob of orderBys) {
      const parsed = orderByFieldAndDir(ob as OrderByExpr);
      if (!parsed) continue;
      const { field, dir } = parsed;
      const av = a[field] ?? null;
      const bv = b[field] ?? null;
      if (av === bv) continue;
      if (av === null) return dir === 'asc' ? 1 : -1;
      if (bv === null) return dir === 'asc' ? -1 : 1;
      const ac = av instanceof Date ? av.getTime() : av;
      const bc = bv instanceof Date ? bv.getTime() : bv;
      if ((ac as number) < (bc as number)) return dir === 'asc' ? -1 : 1;
      if ((ac as number) > (bc as number)) return dir === 'asc' ? 1 : -1;
    }
    return 0;
  });
}

// ── Field projection ──────────────────────────────────────────────────────────

function applyFields(rows: Row[], fields: object | null): Row[] {
  if (!fields) return rows;
  return rows.map((row) => {
    const out: Row = {};
    for (const [alias, colRef] of Object.entries(fields as Record<string, unknown>)) {
      if (isColumn(colRef)) {
        out[alias] = row[colName(colRef)];
      } else if (colRef != null && typeof colRef === 'object' && 'queryChunks' in colRef) {
        // count() or other aggregate — return a numeric-looking value
        out[alias] = String(rows.length);
      } else {
        out[alias] = row[alias];
      }
    }
    return out;
  });
}

// ── Public factory ────────────────────────────────────────────────────────────

export interface TableStore {
  store: Store;
  primaryKey: (row: Row) => string;
}

export type TableMap = Map<object, TableStore>;

function resolveStore(tableMap: TableMap, tableRef: object): TableStore | null {
  return tableMap.get(tableRef) ?? null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn = (...args: any[]) => any;

export function createMockDb(tableMap: TableMap) {
  function makeSelectBuilder(tableRef: object | null, fields: object | null) {
    let currentTableRef = tableRef;
    let whereExpr: unknown = null;
    const orderBys: unknown[] = [];
    let limitVal: number | null = null;
    let offsetVal: number | null = null;
    const joins: Array<{ tableRef: object; onExpr: unknown; kind: 'inner' | 'left' }> = [];

    const builder = {
      from(table: object) {
        currentTableRef = table;
        return builder;
      },
      innerJoin(joinTable: object, onExpr: unknown) {
        joins.push({ tableRef: joinTable, onExpr, kind: 'inner' });
        return builder;
      },
      leftJoin(joinTable: object, onExpr: unknown) {
        joins.push({ tableRef: joinTable, onExpr, kind: 'left' });
        return builder;
      },
      where(expr: unknown) {
        whereExpr = expr;
        return builder;
      },
      orderBy(...args: unknown[]) {
        orderBys.push(...args);
        return builder;
      },
      limit(n: number) {
        limitVal = n;
        return builder;
      },
      offset(n: number) {
        offsetVal = n;
        return builder;
      },
      then(resolve: AnyFn, reject?: AnyFn) {
        const execute = () => {
          if (!currentTableRef) return [];
          const ts = resolveStore(tableMap, currentTableRef);
          if (!ts) return [];

          // Handle JOINs: produce cross-joined rows filtered by ON condition.
          // Merged rows keep __joinSources__ so projection and evalWhere can look up
          // the correct source row per column even when column names collide (e.g. "id").
          let rows: Row[];
          if (joins.length > 0) {
            // Wrap primary table rows with __joinSources__
            let combined: Array<Row & { __joinSources__: Record<string, Row> }> = Array.from(
              ts.store.values(),
            ).map((r) => ({
              ...r,
              __joinSources__: { [tableKey(currentTableRef as object)]: r },
            }));
            for (const join of joins) {
              const joinTs = resolveStore(tableMap, join.tableRef);
              const joinRows = joinTs ? Array.from(joinTs.store.values()) : [];
              const next: Array<Row & { __joinSources__: Record<string, Row> }> = [];
              for (const leftRow of combined) {
                let matched = false;
                for (const rightRow of joinRows) {
                  const newSources: Record<string, Row> = {
                    ...leftRow.__joinSources__,
                    [tableKey(join.tableRef)]: rightRow,
                  };
                  // Flat merge (right takes precedence) for fallback field access
                  const mergedRow: Row & { __joinSources__: Record<string, Row> } = {
                    ...leftRow,
                    ...rightRow,
                    __joinSources__: newSources,
                  };
                  if (evalWhere(join.onExpr, mergedRow, newSources)) {
                    next.push(mergedRow);
                    matched = true;
                  }
                }
                if (!matched && join.kind === 'left') {
                  next.push({ ...leftRow });
                }
              }
              combined = next;
            }
            rows = combined as Row[];
          } else {
            rows = Array.from(ts.store.values());
          }

          if (fields && Object.values(fields).some((v) => {
            return v != null && typeof v === 'object' && 'queryChunks' in v && !isColumn(v);
          })) {
            // Aggregate query (count, max, etc.) — compute per-field
            const filtered = whereExpr
              ? rows.filter((r) => {
                  const src = (r as Record<string, unknown>).__joinSources__ as Record<string, Row> | undefined;
                  return evalWhere(whereExpr, r, src);
                })
              : rows;
            const out: Row = {};
            for (const [alias, colRef] of Object.entries(fields as Record<string, unknown>)) {
              if (isColumn(colRef)) {
                out[alias] = filtered[0]?.[colName(colRef as object)] ?? null;
              } else if (
                colRef != null &&
                typeof colRef === 'object' &&
                !Array.isArray(colRef) &&
                !isColumn(colRef) &&
                !('queryChunks' in (colRef as object))
              ) {
                // nested object field (e.g. user: { id: adminUser.id, ... })
                const nested: Row = {};
                for (const [nestedAlias, nestedRef] of Object.entries(colRef as Record<string, unknown>)) {
                  if (isColumn(nestedRef)) {
                    nested[nestedAlias] = filtered[0]?.[colName(nestedRef as object)] ?? null;
                  }
                }
                out[alias] = filtered[0] ? nested : null;
              } else {
                // count() or other aggregate
                const chunks = (colRef as { queryChunks?: unknown[] }).queryChunks ?? [];
                const strs = chunks.filter(isStringChunk).map(strChunkValue).join('').toLowerCase();
                if (strs.includes('count')) {
                  out[alias] = String(filtered.length);
                } else if (strs.includes('max')) {
                  const col = chunks.find(isColumn);
                  if (col) {
                    const vals = filtered.map((r) => r[colName(col)]).filter((v) => v != null);
                    out[alias] = vals.length ? vals.reduce((a, b) => ((a as number) > (b as number) ? a : b)) : null;
                  } else {
                    out[alias] = null;
                  }
                } else {
                  out[alias] = null;
                }
              }
            }
            return [out];
          }

          if (fields) {
            // Check if any field is a nested object (not a column, not an aggregate)
            const hasNestedObj = Object.values(fields as Record<string, unknown>).some(
              (v) => v != null && typeof v === 'object' && !Array.isArray(v) && !isColumn(v) && !('queryChunks' in (v as object))
            );
            if (hasNestedObj) {
              const filtered = whereExpr
                ? rows.filter((r) => {
                    const src = (r as Record<string, unknown>).__joinSources__ as Record<string, Row> | undefined;
                    return evalWhere(whereExpr, r, src);
                  })
                : rows;
              const result = filtered.map((row) => {
                // __joinSources__ maps String(tableRef) → original row for that table.
                // Use it during projection to resolve column values from the correct source.
                const joinSources = (row as Record<string, unknown>).__joinSources__ as
                  | Record<string, Row>
                  | undefined;

                function resolveColValue(colRef: unknown): unknown {
                  if (!isColumn(colRef)) return undefined;
                  const col = colRef as { name: string; table: object };
                  // If we have join sources, look up the source row for this column's table
                  if (joinSources) {
                    const sourceRow = joinSources[tableKey(col.table)];
                    if (sourceRow !== undefined) return sourceRow[col.name];
                  }
                  return row[col.name];
                }

                const out: Row = {};
                for (const [alias, colRef] of Object.entries(fields as Record<string, unknown>)) {
                  if (isColumn(colRef)) {
                    out[alias] = resolveColValue(colRef);
                  } else if (colRef != null && typeof colRef === 'object' && !Array.isArray(colRef) && !('queryChunks' in (colRef as object))) {
                    const nested: Row = {};
                    for (const [nestedAlias, nestedRef] of Object.entries(colRef as Record<string, unknown>)) {
                      if (isColumn(nestedRef)) {
                        nested[nestedAlias] = resolveColValue(nestedRef);
                      }
                    }
                    out[alias] = nested;
                  } else {
                    out[alias] = row[alias];
                  }
                }
                return out;
              });
              const sorted = applyOrderBy(result, orderBys);
              const sliced = offsetVal != null ? sorted.slice(offsetVal) : sorted;
              return limitVal != null ? sliced.slice(0, limitVal) : sliced;
            }
          }

          if (whereExpr) rows = rows.filter((r) => {
            const src = (r as Record<string, unknown>).__joinSources__ as Record<string, Row> | undefined;
            return evalWhere(whereExpr, r, src);
          });
          rows = applyOrderBy(rows, orderBys);
          if (offsetVal != null) rows = rows.slice(offsetVal);
          if (limitVal != null) rows = rows.slice(0, limitVal);
          if (fields) rows = applyFields(rows, fields);
          return rows;
        };
        return Promise.resolve().then(execute).then(resolve, reject);
      },
    };
    return builder;
  }

  const db = {
    select(fields?: object) {
      return makeSelectBuilder(null, fields ?? null);
    },

    insert(tableRef: object) {
      return {
        values(data: Row | Row[]) {
          const rows = Array.isArray(data) ? data : [data];
          return {
            async onConflictDoNothing() {
              const ts = resolveStore(tableMap, tableRef);
              if (!ts) return [];
              for (const row of rows) {
                const pk = ts.primaryKey(row);
                if (!ts.store.has(pk)) ts.store.set(pk, { ...row });
              }
              return [];
            },
            onConflictDoUpdate({ set }: { target: unknown; set: Row }) {
              const ts = resolveStore(tableMap, tableRef);
              const execute = (): Row[] => {
                if (!ts) return [];
                const results: Row[] = [];
                for (const row of rows) {
                  const pk = ts.primaryKey(row);
                  if (ts.store.has(pk)) {
                    const existing = ts.store.get(pk)!;
                    const next: Row = { ...existing };
                    for (const [k, v] of Object.entries(set)) {
                      if (v != null && typeof v === 'object' && 'queryChunks' in (v as object)) {
                        next[k] = evalSqlValue(v, existing, k);
                      } else {
                        next[k] = v;
                      }
                    }
                    ts.store.set(pk, next);
                    results.push(next);
                  } else {
                    ts.store.set(pk, { ...row });
                    results.push({ ...row });
                  }
                }
                return results;
              };
              return {
                then(resolve: AnyFn, reject?: AnyFn) {
                  return Promise.resolve().then(execute).then(resolve, reject);
                },
                async returning() {
                  return execute();
                },
              };
            },
            async returning() {
              const ts = resolveStore(tableMap, tableRef);
              if (!ts) return [];
              const results: Row[] = [];
              for (const row of rows) {
                const pk = ts.primaryKey(row);
                ts.store.set(pk, { ...row });
                results.push({ ...row });
              }
              return results;
            },
          };
        },
      };
    },

    update(tableRef: object) {
      return {
        set(data: Row) {
          return {
            where(whereExpr: unknown) {
              const ts = resolveStore(tableMap, tableRef);
              const applyUpdate = (target: Store) => {
                const updated: Row[] = [];
                for (const [pk, row] of target) {
                  if (evalWhere(whereExpr, row)) {
                    const next: Row = { ...row };
                    for (const [k, v] of Object.entries(data)) {
                      if (v != null && typeof v === 'object' && 'queryChunks' in (v as object)) {
                        next[k] = evalSqlValue(v, row, k);
                      } else {
                        next[k] = v;
                      }
                    }
                    target.set(pk, next);
                    updated.push(next);
                  }
                }
                return updated;
              };
              return {
                async returning() {
                  if (!ts) return [];
                  return applyUpdate(ts.store);
                },
                then(resolve: AnyFn, reject?: AnyFn) {
                  return Promise.resolve()
                    .then(() => { if (ts) applyUpdate(ts.store); })
                    .then(resolve, reject);
                },
              };
            },
          };
        },
      };
    },

    delete(tableRef: object) {
      return {
        where(whereExpr: unknown) {
          const ts = resolveStore(tableMap, tableRef);
          const execute = (): Row[] => {
            if (!ts) return [];
            const deleted: Row[] = [];
            for (const [pk, row] of ts.store) {
              if (evalWhere(whereExpr, row)) {
                deleted.push({ ...row });
                ts.store.delete(pk);
              }
            }
            return deleted;
          };
          return {
            then(resolve: AnyFn, reject?: AnyFn) {
              return Promise.resolve().then(execute).then(resolve, reject);
            },
            async returning() {
              return execute();
            },
          };
        },
      };
    },

    async transaction<T>(callback: (tx: typeof db) => Promise<T>): Promise<T> {
      return callback(db);
    },

    execute: jest.fn().mockResolvedValue({ rows: [{ result: 1 }] }),
  };

  return db;
}

export type MockDb = ReturnType<typeof createMockDb>;
