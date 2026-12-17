# 抽检清单与测试集复核队列

> **诚实声明**：本清单由脚本自动分层抽样生成，所有样本均已通过程序化几何校验、像素墨迹核验、双缺陷四态校验与参考 CSS 零像素差回放（`automatedCheck: PASSED`）。人工逐图抽检与测试集双人仲裁状态均如实标记为 `PENDING_HUMAN_REVIEW`，未编造任何人工通过记录。

- 分层抽检样本数：**210** 张（覆盖 21 个家族 × ≥10 张/家族，含全部 5 类缺陷、正常图、双缺陷与移动端小屏）
- 测试集逐图复核队列：**300** 张（`test.jsonl` 全部样本）

## 各家族抽检样单（前 30 条预览，完整列表见 `spot_check_manifest.json`）

| ID | Split | 家族 | 视口 | Rule | 缺陷类型 | 自动验收 | 人工复核状态 |
|---|---|---|---|---|---|---|---|
| d0001 | train | f01 | 390x844 | left_group | normal | PASSED | PENDING_HUMAN_REVIEW |
| d0002 | train | f01 | 1280x800 | none | normal | PASSED | PENDING_HUMAN_REVIEW |
| d0014 | train | f01 | 1280x800 | left_group | text_overlap | PASSED | PENDING_HUMAN_REVIEW |
| d0011 | train | f01 | 430x932 | left_group | text_clipping | PASSED | PENDING_HUMAN_REVIEW |
| d0003 | train | f01 | 430x932 | left_group | low_contrast | PASSED | PENDING_HUMAN_REVIEW |
| d0006 | train | f01 | 1280x800 | left_group | image_distortion | PASSED | PENDING_HUMAN_REVIEW |
| d0013 | train | f01 | 390x844 | left_group | element_misalignment | PASSED | PENDING_HUMAN_REVIEW |
| d0015 | train | f01 | 430x932 | none | text_overlap + low_contrast | PASSED | PENDING_HUMAN_REVIEW |
| d0010 | train | f01 | 1280x800 | left_group | image_distortion + text_clipping | PASSED | PENDING_HUMAN_REVIEW |
| d0020 | train | f01 | 1440x900 | left_group | image_distortion + element_misalignment | PASSED | PENDING_HUMAN_REVIEW |
| d0101 | train | f02 | 390x844 | none | normal | PASSED | PENDING_HUMAN_REVIEW |
| d0104 | train | f02 | 1440x900 | none | normal | PASSED | PENDING_HUMAN_REVIEW |
| d0120 | train | f02 | 1440x900 | none | text_overlap | PASSED | PENDING_HUMAN_REVIEW |
| d0105 | train | f02 | 390x844 | none | text_clipping | PASSED | PENDING_HUMAN_REVIEW |
| d0106 | train | f02 | 1280x800 | none | low_contrast | PASSED | PENDING_HUMAN_REVIEW |
| d0119 | train | f02 | 430x932 | none | image_distortion | PASSED | PENDING_HUMAN_REVIEW |
| d0102 | train | f02 | 1280x800 | left_group | element_misalignment | PASSED | PENDING_HUMAN_REVIEW |
| d0107 | train | f02 | 430x932 | left_group | image_distortion + low_contrast | PASSED | PENDING_HUMAN_REVIEW |
| d0110 | train | f02 | 1280x800 | none | image_distortion + text_overlap | PASSED | PENDING_HUMAN_REVIEW |
| d0112 | train | f02 | 1440x900 | left_group | image_distortion + text_clipping | PASSED | PENDING_HUMAN_REVIEW |
| d0213 | train | f03 | 390x844 | none | normal | PASSED | PENDING_HUMAN_REVIEW |
| d0204 | train | f03 | 1440x900 | none | normal | PASSED | PENDING_HUMAN_REVIEW |
| d0202 | train | f03 | 1280x800 | none | text_overlap | PASSED | PENDING_HUMAN_REVIEW |
| d0208 | train | f03 | 1440x900 | none | text_clipping | PASSED | PENDING_HUMAN_REVIEW |
| d0203 | train | f03 | 430x932 | none | low_contrast | PASSED | PENDING_HUMAN_REVIEW |
| d0201 | train | f03 | 390x844 | none | image_distortion | PASSED | PENDING_HUMAN_REVIEW |
| d0212 | train | f03 | 1440x900 | left_group | element_misalignment | PASSED | PENDING_HUMAN_REVIEW |
| d0205 | train | f03 | 390x844 | left_group | image_distortion + element_misalignment | PASSED | PENDING_HUMAN_REVIEW |
| d0210 | train | f03 | 1280x800 | left_group | image_distortion + low_contrast | PASSED | PENDING_HUMAN_REVIEW |
| d0207 | train | f03 | 430x932 | left_group | text_clipping + element_misalignment | PASSED | PENDING_HUMAN_REVIEW |