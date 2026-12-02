// A semantic query (Malloy) is shown with the warehouse SQL it compiled to in one comment
// block below it: the reader can audit what ran, the highlighter mutes the whole block as a
// comment, and the copied text is still a runnable query.
export function queryWithCompiledSql(query, warehouseSql) {
  if (!warehouseSql) return query
  // A `*/` inside the SQL would end the comment early.
  const sql = warehouseSql.trim().replaceAll('*/', '* /')
  return `${query.trimEnd()}\n\n/* SQL that ran in the warehouse:\n\n${sql}\n*/`
}
