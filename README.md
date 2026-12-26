# Liblib Helper

在 Liblib 和 Civitai 的模型页面保存封面、作者示例和模型资料。脚本只请求资料与示例媒体，不下载模型权重。代码公开，仅限个人学习编程技术使用。

## 使用

1. 按原方式将 [liblib_helper_last.js](liblib_helper_last.js) 的完整内容安装到油猴。脚本是单文件，无需构建或加载第三方转换库。浏览器需支持目录选择和读写授权。
2. 在模型详情页选定版本，等页面切换完毕后点击悬浮面板的「下载封面+生成信息」。选择保存资料的父目录，允许读写。Civitai 有多个文件时可核对名称、大小和文件 ID，主文件默认勾选。
3. 「同时保存兼容 TXT」默认勾选，保存前可取消。该选项只影响主 TXT 和 `example.txt` 的新建。已有 TXT 一律保留，补齐参数后请查看最新的 `example.json`。
4. 保存中可点「取消保存」。弹窗列出缺失阶段、媒体 ID、原因和恢复结果。可单独补齐时点击「重试失败项」，它沿用上次任务的版本、文件和目录。若地址失效或页面数据缺失，请回到目标版本重新采集。

Civitai 以选中的文件名去掉最后一个扩展名作为素材目录名。Liblib 只保存资料时，使用经过文件名清洗的「模型名_版本名」目录，`modelFile` 为 `null`。可核实的平台原始文件名另存为 `sourceFile`。外部封面放在父目录，素材目录内的封面也保留在示例列表中。同名媒体自动改名，旧媒体不会被覆盖。

|文件|内容|
|---|---|
|`model.json`|模型与版本主记录，含原始基础模型名、触发词、封面、作者介绍片段和权重候选|
|`example.json`|同一批次的版本触发词和逐项媒体记录。下载状态与参数状态独立，ID 和 seed 均为字符串或 `null`|
|`model.md`|关于此版本和模型介绍。保留安全链接，图片以说明和链接表示，转换过程不会请求图片|
|`模型名.txt` 和 `example.txt`|旧版兼容文本。Civitai 示例为连续的 JSON 对象，Liblib 示例为纯文本提示词|

## 冲突与恢复

两个 JSON 的 `schemaVersion` 均为 2，并共享 `generationId`。读取时应核对两者的批次和版本。目录已有其他版本、不同文件、损坏或未知格式的资料时，脚本会停止替换。采集失败时只沿用经核实属于同一目标的旧值。无法核实无 ID 媒体的归属时，不会按顺序或文件名分配旧提示词。

浏览器不能跨文件一次提交。写入期间会出现 `.liblib-helper-v2.pending.json` 和本批次的 `.tmp`、`.bak` 文件。脚本先暂存回读并备份，再依次写入 `model.md`、`example.json`、`model.json`。整组回读通过后才提交并清理。

若保存中断，请保留现场，重新选择同一目标并授权原父目录。脚本会优先回退未提交的批次，或核对已提交批次后继续清理。出现「保留现场」时，请勿把目录中的三份文件当作完整新版本。保留标记和备份，核对提示中的冲突，必要时另选目录。回退只涉及本次 V2 三文件，已保存的媒体、用户权重和 TXT 均保留。

## 离线验证

在工程根目录使用 Node.js 24 运行，无需安装任何依赖。

```powershell
node --check .\liblib_helper_last.js
node --test --test-reporter=spec .\tests\*.test.mjs
git diff --check
```

测试在隔离环境运行脚本的原始面板入口，使用合成页面、模拟网络、内存文件句柄、固定时钟和测试 UUID。纯函数边界测试另在内存中暴露测试引用。常规测试只读取已交付样例。如需重新生成，运行 `node .\tests\samples.test.mjs --write`，该命令只更新下列六个样例文件。

|模拟平台|模型|示例|介绍|
|---|---|---|---|
|Civitai|[model.json](samples/civitai/model.json)|[example.json](samples/civitai/example.json)|[model.md](samples/civitai/model.md)|
|Liblib|[model.json](samples/liblib/model.json)|[example.json](samples/liblib/example.json)|[model.md](samples/liblib/model.md)|

样例中的 `local` 指模拟保存时内存目录中已有文件，样例包仅包含资料。测试没有访问真实站点、运行真实下载或使用真实模型库，也未验证浏览器的实际授权界面、跨站点并发写入及系统级断电恢复。
