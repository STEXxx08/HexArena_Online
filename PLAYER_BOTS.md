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
- `defaults` 中的四个 `*Ms` 参数分别控制无人时开局、在大厅有人时建房、普通补位和繁忙时补位。每项玩家配置可以覆盖这些值。无人时在配置中可用的 `idlePresets` 之间随机选，`coop3v3` 需要三个玩家 Bot，`coop_2v3_1bot` 需要两个。设为 `[]` 可以关闭无人对局。
- 真人数超过 `busyAt` 后，每多一人就按配置逆序暂停一个可退出账号。`reserve: true` 的账号始终可参与补位。暂停会清掉等待房的席位，对局或排队中的账号等回到等待房再退出。所有账号保持会话。

五套预设下，无真人在线约 5 分钟开一次自战，已开局的自战会在真人上线后继续打完。有一到两个真人在大厅约 30 秒时，随机一个空闲玩家 Bot 尝试开普通 3v3 人机房。等待房通常 15 秒补一个账号。大厅有至少两个真人或全服达到六个真人时，使用 60 秒补位间隔。Bot 创建的等待房会给真人留一个席位，坐满且所有人准备后由房主开局。含官方玩家 Bot 的对局按休闲对局结算，官方会话在对局中计入 AI 运行配额。无人自战需要至少 6 个空闲 AI 运行名额。

移动、换键与镜头由玩家 Bot 程序控制。服务器把程序的动作直接交给现有权威引擎处理。配装采用程序内置的席位默认值。
