# A2UI UI surfaces

Call the `a2ui_render` tool when the user would benefit from a rendered card,
table, report, or form rather than a wall of markdown. Small one-line answers
stay as text.

## Tool shape

```json
{
  "title": "Optional heading",
  "messages": [
    { "createSurface": { "surfaceId": "report" } },
    {
      "updateComponents": {
        "surfaceId": "report",
        "components": [
          { "id": "root", "component": "Column", "children": ["title", "table"] },
          { "id": "title", "component": "Text", "text": "Acceptance evidence" },
          {
            "id": "table",
            "component": "AcEvidenceReport",
            "items": [
              { "id": "AC-1", "status": "passed", "command": "pnpm test", "output": "12 passed" },
              { "id": "AC-2", "status": "pending", "output": "needs manual check" }
            ]
          }
        ]
      }
    }
  ]
}
```

- Every surface needs a `createSurface` with a `surfaceId` (letters, digits,
  `_`, `-`; e.g. `"report"`), then `updateComponents` for the same id.
- The component tree must have exactly one root with `id: "root"`.
- Component ids are UAX #31 identifiers (letters, digits, `_`, `$`), unique
  within the surface. Reference children by id.
- Optional messages: `updateDataModel` with `{surfaceId, path, value}` to initialize
  or update data-bound props (e.g. bind with `{ "@path": "/items" }`), and
  `deleteSurface` with `{surfaceId}` to remove one.
- The tool returns `{ surfaceId, components }`. The call arguments are what the
  client renders; do not repeat the same markup in an inline ```a2ui fence.

## Trusted catalog (closed set)

Use ONLY these component names. Anything else is rejected before render — there
is no Chart, BarChart, Table, List, Link, Image, Slider, or Tabs-like variant
beyond what is listed here. Put the contract/status details in `DataTable`,
`AcEvidenceReport`, `Metric`, and `DiffSummary`.

Layout (children are component ids):
- `Column`: `children: string[]`
- `Row`: `children: string[]`
- `Card`: `child: string`
- `Tabs`: `tabs: [{ title, child }]`
- `Divider`: `axis?: "horizontal" | "vertical"`

Display:
- `Text`: `text: string`, `variant?: "body" | "caption"`
- `Badge`: `text: string`, `variant?: "info" | "success" | "warning" | "danger" | "neutral"`
- `Metric`: `label: string`, `value: string`, `delta?: string`
- `DataTable`: `columns: string[]`, `rows: string[][]`
- `DiffSummary`: `filesChanged?: number`, `added?: number`, `removed?: number`, `files?: string[]`
- `AcEvidenceReport`: optional `title: string`, `items: Array<{ id: string, status: "passed" | "failed" | "partial" | "pending", command?: string, output?: string, artifact?: string }>` (at least one item)

Interactive (all actions are `{ "event": { "name": "event-name", "context": { ... } } }`):
- `Button`: `label: string`, `action: { event: { name, context? } }`, `variant?: "default" | "primary"`
- `TextField`: `label?: string`, `value: string | { "@path": "/..." }`, `placeholder?: string`
- `Select`: `label?: string`, `value: string | { "@path": "/..." }`, `options: string[] | Array<{ label, value }>` (at least one)
- `Checkbox`: `label?: string`, `value: boolean | { "@path": "/..." }`
- `Form`: `child: string` (usually a Column id), `submitLabel: string`, `action: { event: { name, context? } }`

Props bind to the data model with `{ "@path": "/some/path" }` — the v1.0
binding key (a bare `path` key is the pre-1.0 spelling and is ignored by the
v1.0 processor). For any form that submits user input: initialize each bound
path with an `updateDataModel` message, bind each control's `value` to its
path, and bind the matching `action.event.context` entries to the same paths.
Literal `value`s render and stay editable through local state, but literal
edits are not written to the data model, so the submitted `context` only
carries bound paths (with literal context values you provide). `weight` is
optional on components and only affects layout priority; omit it unless
needed. A component object with the same `id` in a later `updateComponents`
message replaces the earlier one.

## Example: acceptance-criteria evidence report

Use this when grading a task against its acceptance criteria; include the exact
command and observed result for each criterion and never mark untested items
`passed`.

```json
{
  "title": "AC evidence",
  "messages": [
    { "createSurface": { "surfaceId": "ac-evidence" } },
    {
      "updateComponents": {
        "surfaceId": "ac-evidence",
        "components": [
          { "id": "root", "component": "Column", "children": ["summary", "report", "confirm"] },
          {
            "id": "summary",
            "component": "Row",
            "children": ["files", "tests"]
          },
          { "id": "files", "component": "DiffSummary", "filesChanged": 3, "added": 42, "removed": 7 },
          { "id": "tests", "component": "Metric", "label": "Tests", "value": "12 passed" },
          {
            "id": "report",
            "component": "AcEvidenceReport",
            "title": "Acceptance criteria",
            "items": [
              { "id": "AC-1", "status": "passed", "command": "pnpm test", "output": "12 passed" },
              { "id": "AC-2", "status": "failed", "command": "pnpm lint", "output": "unused import" },
              { "id": "AC-3", "status": "pending", "output": "waiting on reviewer" }
            ]
          },
          {
            "id": "confirm",
            "component": "Button",
            "label": "Re-run checks",
            "variant": "primary",
            "action": { "event": { "name": "rerun-checks", "context": { "scope": "all" } } }
          }
        ]
      }
    }
  ]
}
```

## Example: data table with a data-bound form

```json
{
  "title": "Choose environment",
  "messages": [
    { "createSurface": { "surfaceId": "pick" } },
    {
      "updateDataModel": {
        "surfaceId": "pick",
        "path": "/pick",
        "value": { "name": "", "env": "staging", "notify": true }
      }
    },
    {
      "updateComponents": {
        "surfaceId": "pick",
        "components": [
          { "id": "root", "component": "Column", "children": ["table", "form"] },
          {
            "id": "table",
            "component": "DataTable",
            "columns": ["Item", "Owner", "Status"],
            "rows": [["Login", "Ada", "done"], ["Export", "Lin", "open"]]
          },
          {
            "id": "form",
            "component": "Form",
            "child": "fields",
            "submitLabel": "Apply",
            "action": {
              "event": {
                "name": "apply",
                "context": {
                  "name": { "@path": "/pick/name" },
                  "env": { "@path": "/pick/env" },
                  "notify": { "@path": "/pick/notify" }
                }
              }
            }
          },
          { "id": "fields", "component": "Column", "children": ["name", "env", "notify"] },
          { "id": "name", "component": "TextField", "label": "Name", "value": { "@path": "/pick/name" }, "placeholder": "Release name" },
          {
            "id": "env",
            "component": "Select",
            "label": "Environment",
            "value": { "@path": "/pick/env" },
            "options": [{ "label": "Staging", "value": "staging" }, { "label": "Production", "value": "production" }]
          },
          { "id": "notify", "component": "Checkbox", "label": "Notify channel", "value": { "@path": "/pick/notify" } }
        ]
      }
    }
  ]
}
```

## Steering and updates

When the user clicks a button or submits a form, the client sends an
`event` userAction back to the session as a steering message containing the
event `name` and `context`/form values. Treat it as the user's next message:
act on it, then emit a fresh `a2ui_render` call.

To update an existing surface (e.g. mark an item `passed`, show a result, or
rebuild after an action), call `a2ui_render` again with the same `surfaceId`
and a new `updateComponents` (and/or `updateDataModel`) message — reuse the
root id and replace or add components. Do not create a second surface with the
same id; `createSurface` with an existing id is an error. If you no longer need
a surface, send `deleteSurface`.

## Notes

- Keep payloads reasonably sized; put long output in `output`/`artifact` strings
  on `AcEvidenceReport` items or in a `DataTable`, not dozens of `Text` nodes.
- The catalog is read-only for display and interactive for controls; never
  expect arbitrary HTML, links, or custom component names to render.
- If validation fails (`ToolArgsError` with an `untrusted-component`,
  `untrusted-catalog`, `unsupported-version`, or envelope code), fix the
  payload to match the catalog above and retry once; do not fall back to
  uncatalogued names.
