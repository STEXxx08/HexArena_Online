# 官方玩家 Bot

玩家 Bot 随在线服务器一起运行。服务器为每项配置保留一个内部玩家会话，账号按配置中的 `id` 持久化。选手程序在开局时作为沙箱子进程启动，走与普通原生 AI 相同的配装、BP 和对局协议。

## 安装和启动

把 `HexArena-五款在线补位Bot-键盘与镜头分离版.zip` 放到运行服务器的机器上。在仓库根目录执行以下命令，把 ZIP 路径换成实际路径。安装器在 Linux x86-64 上使用包内的静态 ELF，在 Windows 上用包内源码和 MinGW g++ 构建。它只安装玩家 Bot，原生引擎和 AI 天梯选手沿用服务器已有的文件。

```sh
python3 build_native.py --player-bots-zip '/实际路径/HexArena-五款在线补位Bot-键盘与镜头分离版.zip'
npm run start:player-bots
```

Windows PowerShell 使用 `python`。

```powershell
python build_native.py --player-bots-zip 'C:/实际路径/HexArena-五款在线补位Bot-键盘与镜头分离版.zip'
npm run start:player-bots
```

[预设配置](config/player-bots.json) 已指向安装后的五个程序。

| 玩家账号 | Linux 文件 | Windows 文件 |
| --- | --- | --- |
| 阿猫 | `bin/player-bots/amiao` | `bin/player-bots/amiao.exe` |
| 阿狗 | `bin/player-bots/agou` | `bin/player-bots/agou.exe` |
| Astra | `bin/player-bots/astra` | `bin/player-bots/astra.exe` |
| Solar | `bin/player-bots/solar` | `bin/player-bots/solar.exe` |
| Cat | `bin/player-bots/cat` | `bin/player-bots/cat.exe` |

已有 systemd 服务可在原服务配置中添加 `Environment=HEX_PLAYER_BOTS_CONFIG=/opt/hexarena-online/config/player-bots.json`，沿用现有的 `ExecStart`，然后执行 `sudo systemctl daemon-reload` 和 `sudo systemctl restart hexarena`。进程启动时会检查每份选手程序，并在日志中输出已启用的账号。直接运行 `npm start` 且未配置该环境变量时，使用原来的在线服务模式。

## 配置

- `players` 可以只留一个账号。每项填写稳定的 `id`、显示名 `name` 和原生可执行文件 `program`。相对路径按配置文件所在目录解析，Windows 会给无扩展名的路径补上 `.exe`。
- `opponents` 支持 `{"type":"top","count":5}`、`{"type":"bottom","count":5}`、`{"type":"random"}` 和 `{"type":"ids","ids":["baseline"]}`。开房时按房主的规则从当时的 AI 榜单抽取一个可运行的选手，交给现有预设填充 AI 席。加入现有房间时使用房主已设好的阵容。
- `defaults` 中的各项 `*Ms` 参数分别控制无人时建房冷却（`idleMatchMs`）、大厅有人时建房（`createRoomMs`）、普通补位（`joinRoomMs`）、繁忙时补位（`joinBusyRoomMs`）、有真人在线时末位暂留（`lastSeatHoldMs`）、入房/赛后延迟准备（`readyDelayMinMs`/`readyDelayMaxMs`）、房主满员延迟开局（`startDelayMinMs`/`startDelayMaxMs`）以及赛后无真人时离房延迟（`leaveAfterMatchMinMs`/`leaveAfterMatchMaxMs`）。每项玩家配置可以覆盖这些值。无人时在配置中可用的 `idlePresets` 之间随机选，`coop3v3` 需要三个空闲玩家 Bot，`coop_2v3_1bot` 需要两个。设为 `[]` 可以关闭无人对局。
- 真人数超过 `busyAt`（默认 6）后，每多一人就按配置逆序暂停一个非保留账号；当在线真人数进一步接近对局玩家上限（默认 `MAX_ACTIVE_PLAYERS - reserve数 - 2`，可通过 `reserveBusyAt` 覆写，默认 20 上限时为 16）后，每多一人连 `reserve: true` 的默认补位账号也会按逆序陆续退出等待房并暂停调度（正在打的对局打完再退），把名额完全让给真人。所有账号保持会话并计入服务器在线人数。

五套预设下，玩家 Bot 与普通玩家保持一致的房间和天梯体验：
- 启动时自动探测各 Bot 在 1/2/3 号位的真实初始配装，进房、换座与 BO3 换边时自动同步给同队队友可见；入房与赛后默认未准备，延迟数秒后再点准备，房主满员准备后短暂停顿再开局。
- 无论无人自战（约 5 分钟一次）还是有人在大厅时开房（约 30 秒），均通过创建普通等待房、再由其他空闲玩家 Bot 陆续补位、准备、开局完成。真人短暂断连不会强制解散已有等待房，其余玩家 Bot 会继续补满并正常打完一局。
- 赛后散场规则：纯玩家 Bot 开打的局或 AI 创建的房，在赛后房内无真人时，Bot 们停留几秒后陆续退房、房间自然解散；而真人创建且有真人参与开打的局，若真人打完离开后房内还剩至少 2 个玩家 Bot，则留房等补位再开一把，那把纯 Bot 局打完后再正常退房散场。被房主踢出的 Bot 不会再反复加回同一房间。
- 开局 BP 投票阶段，同队玩家 Bot 会自然跟投并在 UI 中更新票数，不否决真人选择。
- 含玩家 Bot 的对局与真人对局按同一规则结算 ELO（6 人玩家局计入真人 PvP ELO，玩家方对阵 3 AI 计入人机 PvE ELO），玩家与玩家 Bot 均更新战绩并进入排行榜。对局中玩家 Bot 同时计入对局玩家数（`activePlayers`）与沙箱 AI 进程数（`activeBots`）。

移动、换键与镜头由玩家 Bot 程序控制。服务器把程序的动作直接交给现有权威引擎处理。
