# First-attempt failure cases

## base

| ID | Status | Reason | FP | FN |
|---|---|---|---:|---:|
| p0001 | valid | localization | 2 | 1 |
| p0002 | invalid_output | invalid_bbox | 0 | 1 |
| p0003 | invalid_output | invalid_structure | 0 | 1 |
| p0004 | invalid_output | invalid_structure | 0 | 1 |
| p0005 | valid | localization | 4 | 1 |
| p0006 | invalid_output | invalid_bbox | 0 | 1 |
| p0007 | valid | localization | 4 | 1 |
| p0008 | invalid_output | invalid_bbox | 0 | 1 |
| p0009 | valid | localization | 3 | 1 |
| p0010 | invalid_output | invalid_structure | 0 | 1 |
| p0011 | valid | localization | 4 | 0 |
| p0012 | invalid_output | invalid_structure | 0 | 2 |

## qlora

| ID | Status | Reason | FP | FN |
|---|---|---|---:|---:|
| p0001 | invalid_output | invalid_structure | 0 | 1 |
| p0002 | valid | localization | 1 | 1 |
| p0003 | valid | localization | 0 | 1 |
| p0004 | valid | localization | 0 | 1 |
| p0005 | valid | localization | 0 | 1 |
| p0006 | unavailable | http_429 | 0 | 1 |
| p0007 | valid | localization | 1 | 1 |
| p0008 | valid | localization | 0 | 1 |
| p0009 | invalid_output | invalid_structure | 0 | 1 |
| p0010 | valid | localization | 0 | 1 |
| p0011 | unavailable | http_429 | 0 | 0 |
| p0012 | valid | localization | 2 | 2 |
