# Contracts Changelog

## v1.0 (Initial Shared Contract)

- **Scope**: Shared schema, validation rules, and fixtures for Agent A (data & verification), Agent B (model & evaluation), and Agent C (HTTP service, UI, & release).
- **Schemas**:
  - `result.schema.json`: Model/inference `result` (`{"defects": [...]}`).
  - `row.schema.json`: Dataset JSONL line (`id, family, image, width, height, rule, target`).
  - `response.schema.json`: `POST /api/v1/audit` success payload (`version="1.0"`, `width`, `height`, `platform`, `rule`, `engine`, `elapsed_ms`, `result`).
  - `error.schema.json`: Uniform error shape (`{"error": {"code": ..., "message": ...}}`).
  - `demo_cases.schema.json`: Built-in verified replay cases array (`id, title, image, rule, normal, fixed, reference_css`).
- **Coordinate & Sorting Rules**:
  - All `bbox` values are strict integers `[x1, y1, x2, y2]` in original screenshot pixels (top-left origin, bottom-right exclusive): `0 <= x1 < x2 <= width`, `0 <= y1 < y2 <= height`.
  - Defects are sorted by `(y1, x1, type, y2, x2)`.
- **Constraint & Safety Rules**:
  - `element_misalignment` is permitted only when `rule == "left_group"`.
  - `platform == "app"` forces `css_hint` to `null` in HTTP responses and exports.
  - No extra keys (such as `confidence`), no selectors inside `css_hint`, no fabricated exact contrast ratios (`X:1`), and no unverified repair claims.
- **Change Policy**: Any modification to field names, enums (`engine`, `platform`, `rule`, `type`), or bbox conventions must increment the version or update all three tracks (A/B/C) together and record migration notes here.
