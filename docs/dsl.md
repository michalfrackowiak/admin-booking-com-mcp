# Scenario DSL reference

Scenarios are JSON documents (schema version 1, validated by
`packages/core/src/scenario-schema.ts`). Store them via the admin panel,
`scenario_save`, or commit them as files under `scenarios/`.

```jsonc
{
  "id": "price-by-type",           // unique slug
  "name": "Set room prices",
  "description": "…",
  "schemaVersion": 1,
  "values": {                       // value store: plain values + lookup tables
    "priceByType": { "single": 80, "double": 110, "family": 160 }
  },
  "tags": ["pricing"],
  "steps": [ /* see below */ ]
}
```

## Common step fields

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | string | auto | Stable id for event logs |
| `label` | string | – | Human-readable name shown in logs |
| `enabled` | boolean | `true` | Disabled steps are skipped (logged) |
| `when` | expression | – | Guard: step runs only when truthy |
| `onError` | `stop` \| `continue` \| `retry` | `stop` | Failure policy |
| `timeoutMs` | number | config (30s) | Per-step timeout |

## Actions

- `{ "type": "navigate", "url": "{{values.baseUrl}}/hotels" }`
- `{ "type": "click", "locator": L, "within": L? }`
- `{ "type": "fill", "locator": L, "value": "110", "secret": false }`
- `{ "type": "select", "locator": L, "value": "family" }`
- `{ "type": "check", "locator": L, "checked": true }`
- `{ "type": "press", "locator": L?, "key": "Enter" }` (page keyboard when no locator)
- `{ "type": "wait", "ms": 500 }` or `{ "type": "wait", "selector": L }`

## Assertions

- `{ "type": "assert", "kind": "visible" | "hidden", "locator": L }`
- `{ "type": "assert", "kind": "text", "locator": L, "value": "Saved" }` (substring)
- `{ "type": "assert", "kind": "url", "value": "pricing.html" }` (substring)

## Values and extraction

- `{ "type": "setValue", "name": "price", "value": 110 }` → `{{vars.price}}`
- `{ "type": "extract", "locator": L, "attr": "text" | "value" | "href", "into": "total" }` → `{{vars.total}}`
- `{ "type": "extractTable", "locator": "[data-reservation-row]", "into": "reservations", "dedupeKey": "confirmation", "fields": [ … ] }`
  - field: `{ "name", "locator"?: L (row-relative), "valueRef"?: "property.propertyId", "attr"?, "type": "string" | "number" | "money" | "date" }`
  - records land in `ctx.datasets["reservations"]`, visible as `{{reservations}}`
- `{ "type": "export", "name": "reservations", "format": "json" | "csv" | "xlsx" }` → file in the export dir

## Control flow

- `{ "type": "group", "steps": [ … ] }`
- `{ "type": "if", "cond": "values.price > 50", "then": [ … ], "else": [ … ] }`
- `{ "type": "forEach", "list": { "locator": L, "itemAs": "room" }, "do": [ … ], "maxIterations": 100 }`
  - loop variables: `{{room.index}}`, `{{room.text}}`; nested steps may use `within: "item"`
  - the list is re-queried every iteration (survives DOM re-renders and navigate-away-and-back flows)
- `{ "type": "forEach", "list": { "valueRef": "vars.properties", "itemAs": "property" }, "do": [ … ] }`
- `{ "type": "break" }` / `{ "type": "continue" }` — innermost loop
- `{ "type": "callScenario", "scenarioId": "setup", "params": { "p": "x" } }` — values inherited, vars isolated
- `{ "type": "confirm", "message": "Really save all prices?" }` — pauses the run; resume with `run_control`/admin UI
- `{ "type": "log", "message": "price is {{room.name}}", "level": "info" }`

## Locators

A locator is a **ranked list of candidates**; replay tries them in order and the
first match wins. A plain string is shorthand for one CSS candidate. Record with
the admin panel to generate candidates automatically.

```jsonc
[
  { "kind": "role", "role": "button", "name": "Save prices" }, // semantic first
  { "kind": "label", "label": "Price" },
  { "kind": "text", "text": "Save" },
  { "kind": "testId", "testId": "save-prices" },
  { "kind": "css", "css": "#save-prices" },
  { "kind": "xpath", "xpath": "/html/body/main/button" }      // last resort
]
```

Kinds: `role` (+ optional `name`), `label`, `text`, `testId`, `css`, `xpath`.

## Expressions (`when`, `cond`)

Sandboxed — no arbitrary code. Identifiers: `values.x`, `params.x`, `vars.x`
(unknown identifiers are `undefined`), bare loop variables (`room.text`).
Operators: `==  !=  <  <=  >  >=  &&  ||  !  +  -  *  /  %` (string `+`
concatenates; `==` compares loosely for numbers in strings).
Helpers: `contains(h, n)`, `startsWith`, `endsWith`, `lower`, `upper`, `trim`,
`toNumber`, `count`, `isEmpty`, `abs`, `min`, `max`, `round`.

## Templating

`{{values.x}}`, `{{params.x}}`, `{{vars.x}}`, `{{room.name}}` — resolved before
the step runs; unresolved templates fail the step (`E_EXPRESSION`).
