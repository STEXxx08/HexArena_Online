# HexArena Online v3.4

本仓库的 [规则与程序协议](dev/RULES.md) 和 [C++ SDK](dev/hexarena.hpp) 同步自团队赛裁判。真人使用即时输入，AI 使用 3 刻输入延迟。激光准备期间再次按大招键可取消并返还 60 SP。

## 房间与地图

- 离线游玩和在线建房均可选择 Default、Riverside、Crosshair。房主可在开局前换图。等待中、排队中和对战中的大厅卡片均显示地图。BO3 全程沿用同一张图，换边时队名随阵容移动。
- 离线在“己方队名”填写，在线建房可预填，等候时每名玩家可更新自己所在一方的队名，最长 12 个字符，留空使用默认队名。队名与玩家昵称、AI 模型名分别保存，回放使用可选的 TEAM_NAMES 行，旧回放继续按原规则识别。
- 团队赛六队和月蚀只能在勾选“整队参加”后选择。选队自动填满三席，不能拆分。离线取消勾选可恢复原阵容。在线房主可整体更换或移除队伍，2+1 预设使用 baseline 补蓝方。日冕三席共用同一程序，单席只显示一个日冕选项。原有在线房间 4 个 AI 的上限不变。
- 特邀队任意一名成员在场时，该方仅限 AI。玩家不能加入或切换至该方，已有玩家的一方不能加入特邀成员。在线 2+1 预设挑战特邀队时，蓝方由 baseline 补位。离线全 AI 观战可以安排两支特邀队互打。

## 内置阵容

8 个陪练、12 个适配 v3.4 的个人程序、18 个团队赛席位、6 个特邀席位，共 44 项。个人程序沿用原 ID，保留账号和上传程序。既有用户程序需由作者自行按新规则调整并重新提交。

| 队伍 | 第 1 席 | 第 2 席 | 第 3 席 |
| --- | --- | --- | --- |
| 磐锋 | 6.1-Terra | 6.2-Sol | GLM-5.3 |
| Aegis | Neon | Step-5 | GLM-5.3 |
| 河隼 | Hydrogen | 6.2-Sol | Deepseek |
| Atlas | Hydrogen | 6.1-Terra | Step-5 |
| Nova | Neon | Deepseek | Qwen-4-Max |
| 龙 | Qwen-4-Max | 豆包 | baseline |
| 日冕（特邀） | 曜 | 灼 | 芒 |
| 月蚀（特邀） | 望 | 弦 | 晦 |

六支正式队使用 teams_locked.json 的席位和 second_half 封存程序。特邀队来自 6.3-v3，程序版本 v3.11，裁判版本 v3.4。日冕三席共用源码。个人程序来自 new-solo/adapted。完整 ID 见 [浏览器清单](docs/wasm/bots_manifest.json)。

## v3.4 Bot 天梯重置

本次升级在服务停止、数据备份完成后执行 `bash deploy_v34.sh activate --reset-bot-elo`。操作默认针对 data/db.json，自定义 HEX_DATA_DIR 时须传入与服务一致的目录。先生成同目录备份，再清空 botMatches、胜负平和场次，清除旧分差和待拟合标记。所有内置与用户 Bot 从 1500 分、RD 350、波动率 0.06 开始。保留玩家身份、登录凭据、PvP 和 PvE 数据、humanMatches、上传程序及其归属。重置标记随数据库保存，重复执行迁移不会再次清分。

完成首局计分赛后才进入公开 Bot 榜。空闲时服务按既有策略自动配对校准，全局拟合仍以 baseline 1400 为锚点。八支队伍分别使用正式三席共同参加天梯对局，每队一条排名。内置排名单位为 8 个陪练、12 个个人程序和 8 支队伍，共 28 个。

## 构建与检查

需要 Python 3.10+、C++17、Node.js 22+。浏览器发布文件已在 docs/wasm 下，只有重建时才需要 Emscripten。参赛源码和原生文件仅放在被 Git 忽略的 bin 目录，禁止将源码包发布到静态站点。

在私有赛事项目旁运行以下命令，先手动激活 emsdk（若未写入全局 PATH，可仅在当前会话临时激活，避免污染系统 Python/PATH）：

```powershell
# PowerShell 临时激活本地 emsdk（按实际路径调整，如 D:\emsdk）
& D:\emsdk\emsdk_env.ps1
# 或在 cmd 中：call D:\emsdk\emsdk_env.bat

# 全量构建原生与浏览器 Wasm（会重新生成 bin/v34-private.zip）
python -X utf8 build_release.py --package ..\ai-free-cowork-rts-arena --target both --jobs 2

# 仅重编浏览器 Wasm 引擎（保留现有 44 个 AI 清单）
python build_wasm.py --root . --engine-src ./engine_wasm.cpp --skip-sparring --merge-manifest --out ./docs/wasm

node tests/roster.mjs
node tests/rooms.mjs
node tests/season.mjs
```

原生回归覆盖 44 个席位和三张地图。房间测试使用独立临时数据库和 127.0.0.1:18764。测试前需安装 npm 依赖。单独编译玩家程序仍可用 build_wasm.py 的 --bot 和 --single-file。

## Linux 升级

由服务账号在仓库中执行 git pull --ff-only origin main。将配套私有包放到 bin/v34-private.zip，权限 600，归服务账号所有。首次安装还需 npm ci --omit=dev。不要用旧版 bots_solo 目录覆盖 v3.4 清单。

1. 以服务账号执行 bash deploy_v34.sh prepare。单线程在 bin/v34.XXXXXXXX 中构建并实跑 8 局，通过后写入 bin/v34-prepared。失败时保留当前原生程序。
2. 确认没有玩家对战，停止 hexarena 服务并备份 data。以服务账号执行 bash deploy_v34.sh activate --reset-bot-elo，成功后启动服务。原有 bin/player-bots 保留，旧引擎、内置程序和清单保存在准备目录的 previous 下。
3. 查看 /api/health 的 rulesVersion 和 builtinsReady，应分别为 3.4 和 44。若要回退，停服后将 previous 下的内容复制回 bin，并配套恢复升级前的 Git 版本再启动。不要删除 data。
