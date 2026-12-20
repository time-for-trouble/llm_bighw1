# UI-Audit 课程实操演示

2026-12-19 使用当前 OpenRouter DeepSeek V4 临时目标模型录制的真实浏览器操作，画面附中文字幕及鼠标点击提示。

| 视频 | 时长 | 内容 |
|---|---:|---|
| [课堂精简版](ui-audit-classroom.mp4) | 1 分 20 秒 | 开场、成功的 Web 巡检、定位、导出、参考修复、App 模式与正常页 |
| [完整实录](ui-audit-full.mp4) | 1 分 53 秒 | 全部操作与等待，保留会员确认页两次 HTTP 502 及切换样例的过程 |

两版均为 1600×900 的 H.264 MP4，中文字幕，无配音。精简版依据完整实录剪去开头两次失败调用的等待片段。

本次录制采用 `deepseek/deepseek-v4-flash-vision-exp`，当前引擎名称为 `qlora`。真实 Qwen QLoRA 权重训练完成后将替换该临时模型。

## 实际输出

- Web 结算页返回一个文字截断疑点，耗时 5774 ms，预测框仍存在位置偏差。
- App 模式返回一个文字截断疑点，耗时 4031 ms，输出不含候选 CSS。
- 正常基准图返回空缺陷列表，耗时 3228 ms。

演示中的实际下载文件为 [巡检 JSON](exports/audit-result.json) 和 [标框 PNG](exports/audit-annotated.png)。完整请求结果见 [live-responses.json](live-responses.json)，字幕时间点见 [timeline.json](timeline.json)。

![Web 模式实际导出的原图标框](exports/audit-annotated.png)

本地运行方法见[项目 README](../../README.md)，模型训练、复载和实测对照见[组员 B 模型说明](../../docs/model.md)。
