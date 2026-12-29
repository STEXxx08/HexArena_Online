# 官方玩家 Bot

玩家 Bot 随在线服务器一起运行。服务器为每项配置保留一个内部玩家会话，账号按配置中的 `id` 持久化。选手程序在开局时作为沙箱子进程启动，走与普通原生 AI 相同的配装、BP 和对局协议。

## 安装和启动

S2 使用私有源码包 `s2-player-bots-private.zip`。将包放在仓库的 `bin/` 目录，更新仓库后在根目录运行以下命令。Linux 使用 `python3`，Windows 可用 `python`。需要支持 C++20 的 g++ 和当前仓库的 `dev/` 引擎头文件。

```sh
python3 build_native.py --player-bots-zip bin/s2-player-bots-private.zip
```

安装器在临时目录校验并编译全部五个程序，编译成功后替换 `bin/player-bots/` 中的程序。原生引擎、天梯程序和数据库保持原样。已有服务需要重启以重新读取创房规则和探测配装。单独启动可用 `npm run start:player-bots`。

维护者在有私有 `bin/s2-sources/player-bots/` 和 `bin/s2-sources/second_half/` 的开发机上运行 `python player_strategy.py` 生成包。包内含选手源码，仅私下传输。旧版五款补位包仍可由安装器读取，但不含 S2 个人策略。

推车与皇冠分别使用个人赛 Astra（4）、Sol（5）、Neon（1）的决策，映射到 Astra、Solar、Cat。Solar 进攻使用中型双刀前排和重型法杖支援。键盘和镜头控制后的实际动作送回各自的预测队列。阿猫与阿狗保留原有决策。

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
- 房主主动建房时按当前模式的 AI 天梯（含未参赛程序）选对手。Astra 取前 30%，Solar 和 Cat 取前 70%，阿猫和阿狗取后 30%。人数按百分比向上取整，再在范围内随机选择可运行且符合房间限制的程序。没有符合条件的候选时跳过本次建房。加入已有房间沿用原阵容。
- `opponents` 支持 `{"type":"top","percent":30}` 与 `{"type":"bottom","percent":30}`，`percent` 取 1 至 100 的整数。旧的固定 `count`、`random`、`ids` 规则继续可用。不能同时设置 `count` 和 `percent`。
- `defaults` 中的各项 `*Ms` 参数分别控制无人时建房冷却（`idleMatchMs`）、大厅有人时建房（`createRoomMs`）、普通补位（`joinRoomMs`）、繁忙时补位（`joinBusyRoomMs`）、有真人在线时末位暂留（`lastSeatHoldMs`）、入房/赛后延迟准备（`readyDelayMinMs`/`readyDelayMaxMs`）、房主满员延迟开局（`startDelayMinMs`/`startDelayMaxMs`）以及赛后无真人时离房延迟（`leaveAfterMatchMinMs`/`leaveAfterMatchMaxMs`）。每项玩家配置可以覆盖这些值。无人时在配置中可用的 `idlePresets` 之间随机选，`coop3v3` 需要三个空闲玩家 Bot，`coop_2v3_1bot` 需要两个。设为 `[]` 可以关闭无人对局。
- 真人数超过 `busyAt`（默认 6）后，每多一人就按配置逆序暂停一个非保留账号；当在线真人数进一步接近对局玩家上限（默认 `MAX_ACTIVE_PLAYERS - reserve数 - 2`，可通过 `reserveBusyAt` 覆写，默认 20 上限时为 16）后，每多一人连 `reserve: true` 的默认补位账号也会按逆序陆续退出等待房并暂停调度（正在打的对局打完再退），把名额完全让给真人。所有账号保持会话并计入服务器在线人数。

五套预设下，玩家 Bot 与普通玩家保持一致的房间和天梯体验：
- 启动时自动探测各 Bot 在经典三个席位、推车三个进攻和两个防守席位、皇冠两个席位的真实初始配装，进房、换座与 BO3 换边时自动同步给同队队友可见；入房与赛后默认未准备，延迟数秒后再点准备，房主满员准备后短暂停顿再开局。
- 无论无人自战（约 5 分钟一次）还是有人在大厅时开房（约 30 秒），均通过创建普通等待房、再由其他空闲玩家 Bot 陆续补位、准备、开局完成。真人短暂断连不会强制解散已有等待房，其余玩家 Bot 会继续补满并正常打完一局。
- 赛后散场规则：纯玩家 Bot 开打的局或 AI 创建的房，在赛后房内无真人时，Bot 们停留几秒后陆续退房、房间自然解散；而真人创建且有真人参与开打的局，若真人打完离开后房内还剩至少 2 个玩家 Bot，则留房等补位再开一把，那把纯 Bot 局打完后再正常退房散场。被房主踢出的 Bot 不会再反复加回同一房间。
- 经典模式下 Astra、Solar 和 Cat 根据双方配装决定是否换装。推车仅 Cat 使用原选手的换装逻辑。皇冠保留初始配装。
- 每队单独计票。未投票和不换装都不计票。全员已表态且有效票至多指向一人时提前锁定。分票时可一直改票到截止，届时最高票者换装，最高票并列则随机抽一人。
- 真人最后一次改票 1 秒后，玩家 Bot 跟随唯一最高票。真人平票时 Bot 弃票。到点直接按最终票数结算。仍有真人未投票且没有有效票时，Astra 在第 5 秒、Solar 和 Cat 在第 8 秒表态。己方真人全部弃票后，Astra 立即表态，Solar 和 Cat 最多再等 1 秒，最迟仍在第 8 秒表态。需要换装的候选人优先由 Astra 自荐，其他 Bot 弃票。同一时刻有多个候选时随机选择一位。纯 Bot 房直接计算结果。
- 投票规则用 `node tests/bp.mjs` 验证。安装原生程序后可运行 `node tests/bp_online.mjs` 验证真实房间及改票流程。
- 含玩家 Bot 的对局与真人对局按同一规则结算 ELO（6 人玩家局计入真人 PvP ELO，玩家方对阵 3 AI 计入人机 PvE ELO），玩家与玩家 Bot 均更新战绩并进入排行榜。对局中玩家 Bot 仅计入对局玩家数（`activePlayers`），不计入对局 AI 数（`activeBots`）。

移动、换键与镜头由玩家 Bot 程序控制。服务器把程序的动作直接交给现有权威引擎处理。
