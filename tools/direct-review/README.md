# CS2 demo 直读工具

Windows x64 发行包将此工具编译到 `static/direct-review/direct-review.exe`。它使用和死亡证据工具相同版本的 [demoinfocs-golang](https://github.com/markus-wa/demoinfocs-golang/tree/b7de0dd59922)，从文件流或 ZIP 解压流接收数据。它不连接 PostgreSQL，也不向磁盘写 demo、CSV 或轨迹。Node 层负责授权本地目录、检查文件是否改变、限制并发及管理摘要缓存。

## 调用方式

从仓库根目录执行以下 PowerShell 命令。回放示例从摘要获取编号和时钟，以便解析器在所选回合结束后停止后续比赛事件的解码。

```powershell
node scripts/build-direct-review.mjs
$reader = '.\static\direct-review\direct-review.exe'
$archive = 'D:\demos\match.zip'
$list = & $reader -input $archive -list | ConvertFrom-Json
$entry = $list.entries[0].name
$summary = & $reader -input $archive -entry $entry | ConvertFrom-Json
$round = $summary.rounds[0]
$replay = & $reader -input $archive -entry $entry -round $round.number -start-tick $round.startTick -end-tick $round.endTick | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $replay.contentId -ne $summary.contentId) { throw 'Replay source changed' }
```

- `-list` 仅读取 ZIP 目录信息。多条目需通过 `-entry` 指定完整名称。原始 `.dem` 省略 `-entry`。
- 省略 `-round` 返回地图、tickrate、玩家、有效回合、逐人有效敌伤以及有序阵亡事件。添加 `-round` 仅返回该回合存活玩家的位置、朝向和血量。相邻样本至少相隔 `ceil(tickRate / 8)` tick，不补造缺失位置。
- `-start-tick` 与 `-end-tick` 必须成对使用，只能来自相同文件已验证的摘要。不传时会读至比赛尾部以处理可能的回合回滚。传入时仍从文件开头解码到该回合边界，并顺序读取剩余字节核验完整性。ZIP 压缩流本身不支持任意 tick 跳转。
- 两种结果的 `contentId` 均为解压后完整 demo 的小写 SHA-256，包含停止标记后的文件尾。ZIP 还会校验 CRC。收到结果必须在展示前对照原摘要的 `contentId`。
- 输入上限为单独 demo 2 GiB、ZIP 8 GiB。ZIP 最多 4096 条记录、512 个 demo，目录扫描预算 4 MiB。拒绝同名含大小写冲突、路径不安全、加密或不支持的 demo 条目。单个 demo 报文及其 Snappy 解码长度分别限制为 64 MiB。
- 成功时标准输出仅一个 JSON 值。失败时退出码非零，错误标识写入标准错误，不输出玩家身份或文件路径。

## 数据口径

支持标准 CS2 赛事转播 demo。沿用完整分析器的 POV 识别规则，缺少全局状态的个人录屏 demo 不参与统计。只有收到回合开始、比赛已开始、非热身、冻结解除且胜方明确的回合才纳入摘要。服务器计分回滚后，重复回合及其旧轨迹会丢弃。回合总数不符或缺失已完成回合时拒绝摘要。

`startTick` 取冻结解除，`decisionTick` 取胜负已定，`endTick` 取下一回合开始前或比赛结束。胜负已定后发生的击杀仍可计入个人数据。自杀、队伤、无明确杀手的阵亡保留原事件，由上层区分。没有阵亡事件的掉线不会额外记死亡。伤害只累计可确认的敌方实际失血，使用 `HealthDamageTaken` 排除溢出伤害。个人数据使用当回合可确认的玩家身份和阵营，不根据上一回合自动补齐缺席人数。

## 验证

```powershell
go -C tools/direct-review test ./...
go -C tools/direct-review vet ./...
$env:CS2LIGHTER_DIRECT_TEST_DIR = 'D:\demos'
go -C tools/direct-review test -run TestLocalArchiveRoundTrip -v -count=1 -timeout=6m ./...
Remove-Item Env:\CS2LIGHTER_DIRECT_TEST_DIR
```

可选本地测试逐个打开指定目录中的 ZIP，独立核对内容哈希，每场抽查一个回合的坐标与采样时钟，并对首个回合比对提前停止和完整解析的回放。测试只记录汇总结果。

开发验证使用 11 场比赛。共 236 回合、1,646 条阵亡、179,945 点有效敌伤。与 v0.9.0 固定的 Akiver 分析器对照时，仅将旧版的输入改接 ZIP 流并关闭位置提取，两者共用同一 demoinfocs 版本。逐回合胜负、冻结解除和胜负判定时刻，逐事件阵营、击杀、死者、助攻和爆头，以及逐人逐回合敌伤均一致。两个解析器共用底层解码库，此结果仅验证两套统计路径的一致性。该批摘要原始 JSON 合计 332,437 字节，实际缓存由 Node 层压缩保存。
