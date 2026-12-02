# Dot Apps VS Code & Cursor Extension

Syntax highlighting, embedded language support, and authoring snippets for `.app` files.

## Features

- **Embedded language highlighting** inside `.app` HTML files:
  - `<query type="raw-sql">` → SQL with `$param` and `$[identifier]` highlighting
  - `<query type="malloy">` → Malloy keywords, clauses, `@date` literals, operators, and `$param` markers
  - `<query type="python">` → Python
  - `<query type="data">` → JSON
  - `<style>` → CSS, `<script>` → JavaScript
- **Custom Dot Apps tags**: `<theme>`, `<filter>`, `<query>`, `<kpis>`, `<kpi>`, `<chart>`, `<data-table>`, `<column>`, `<column-group>`, `<filter-bar>`, `<control>`, `<tabs>`, `<tab>`, `<grid>`, `<row>`, `<alert>`, `<if>`, and chart annotations.
- **Interpolations**: `{{query.column}}` bindings highlighted in text and attributes.
- **Authoring snippets**: `dot-app-template`, `dot-query-sql`, `dot-query-malloy`, `dot-query-python`, `dot-chart`, `dot-kpis`, `dot-table-pivot`, `dot-filter`, `dot-action`.

## Local Install

Symlink or copy `vscode-extension/` into your extensions directory:

```bash
# VS Code
ln -s "$(pwd)/vscode-extension" ~/.vscode/extensions/getdot.dot-app-0.1.0

# Cursor
ln -s "$(pwd)/vscode-extension" ~/.cursor/extensions/getdot.dot-app-0.1.0
```

Reload the window (`Developer: Reload Window`) and open any `.app` file.
