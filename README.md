<div align="center">

<img src="public/assets/hero-redbrick.webp" alt="猫鼠游戏" width="720">

# 猫鼠游戏 · Cat &amp; Mouse

**一群人，一部手机，一个真实场地 —— 真人版「猫抓老鼠」。**

零依赖 Node.js 实时服务器 · 手机 GPS 定位 · 5 猫 × 6 鼠 · 单房 50 人

![Node](https://img.shields.io/badge/Node.js-%3E%3D18-3c873a?logo=node.js&logoColor=white)
![deps](https://img.shields.io/badge/npm%20dependencies-0-blue)
![frontend](https://img.shields.io/badge/frontend-vanilla%20JS-f7df1e)
![license](https://img.shields.io/badge/license-MIT-green)

</div>

---

## 截图

<table width="100%">
<tr>
<td width="25%" align="center"><img src="docs/screenshots/01-nightmare-cat.png" width="100%" alt="梦魇猫"></td>
<td width="25%" align="center"><img src="docs/screenshots/02-laser-cat.png" width="100%" alt="激光猫"></td>
<td width="25%" align="center"><img src="docs/screenshots/03-king-mouse.png" width="100%" alt="鼠王"></td>
<td width="25%" align="center"><img src="docs/screenshots/04-white-mouse.png" width="100%" alt="小白鼠"></td>
</tr>
<tr>
<td width="25%" align="center"><sub>梦魇猫 · 圈外压黑</sub></td>
<td width="25%" align="center"><sub>激光猫 · 发射光束</sub></td>
<td width="25%" align="center"><sub>鼠王 · 3 命 + 庇护圈</sub></td>
<td width="25%" align="center"><sub>小白鼠 · 奶酪点</sub></td>
</tr>
</table>

> 四张都是仓库里这份代码跑起来的**实机截图**（手机视口 390×844），不是设计稿。房间号、角色名均为测试数据。

---

## 目录

- [这是什么](#这是什么)
- [快速开始](#快速开始)
- [移动端定位要求](#移动端定位要求)
- [画活动范围](#画活动范围)
- [准备阶段：鼠先躲 + 猫的出发圈](#准备阶段鼠先躲--猫的出发圈)
- [玩法速览](#玩法速览)
- [角色一览](#角色一览)
- [房主设置速查](#房主设置速查)
- [配置项](#配置项)
- [部署到公有服务器](#部署到公有服务器)
- [目录结构](#目录结构)
- [常见问题](#常见问题)
- [更新日志](#更新日志)
- [免责声明](#免责声明)
- [许可](#许可)

---

## 这是什么

一个跑在你自己服务器上的**实时定位对战游戏**。不用装 App，同学用手机浏览器打开同一个网址、输入 6 位房间号就能开局：

- 🐭 **鼠**：跑到「黄油点」旁边偷黄油，偷满油量、活到时间结束就赢。
- 🐱 **猫**：在场地里追人，抓光所有鼠就赢；抓不到就靠破坏黄油拖慢进度。
- 🗺️ **地图就是现实场地**：每个人的位置来自手机 GPS，走多少路、绕哪栋楼，全是真的。

一局典型流程：**准备阶段**（鼠先散开，默认 5 分钟，猫只能在出发圈里等）→ 开跑 → 鼠搬油 / 猫抓人 → 偷满 60% 左右的油触发**狂暴终局** → 时间到结算分钱。

它不是「看地图点一点」的网页游戏，而是**把人赶到场地上跑起来**的那种。

---

## 快速开始

需要 **Node.js 18+**（推荐 20 LTS）。不需要 `npm install`。

```bash
# 1. 下载或克隆本仓库
git clone <你的仓库地址> cat-mouse
cd cat-mouse

# 2. 本机调试（纯 HTTP，浏览器定位会被禁用，只适合看界面 / 用总测试摇杆）
node server.js --http
# 打开 http://localhost:3000

# 3. 真机玩（HTTPS，手机浏览器才允许定位）
node server.js
# 默认 https://本机IP:3443 —— 需要先准备 certs/server.crt + certs/server.key
# 没有证书时会打一行警告并自动退回 http://本机IP:3000（手机拿不到定位）
```

启动后控制台会打印管理员账号（默认 `admin`）和**本次启动的随机密码**——仓库里不存任何明文口令。想固定账号密码就设环境变量：

```bash
ADMIN_USER=host ADMIN_PASS='换成你自己的强密码' node server.js
```

```powershell
# Windows PowerShell
$env:ADMIN_USER='host'; $env:ADMIN_PASS='换成你自己的强密码'; node server.js
```

管理员登录后可以：直接建房（不用激活码）、生成一次性建房激活码、看异常消息箱、导出每局 Excel 战绩、热调全部数值。

---

## 移动端定位要求

手机浏览器只在 **HTTPS**（或 localhost）下允许精确定位，所以真机一定要用 `https://`。
自签名证书首次打开会提示不安全，点「高级 → 继续访问」即可。

客户端对定位做了严格处理，宁可暂时不动，也不把你丢到别的地方：

| 精度 | 行为 |
| --- | --- |
| ≤ 30 m | 正常上报，视为精准 |
| 30–60 m | 正常上报，加大平滑 |
| > 60 m | **不上报、不移动**，界面提示「定位不准 · 已暂停上报」 |

自签名证书一条命令就能生成（放进 `certs/`，私钥不会入库）：

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout certs/server.key -out certs/server.crt -subj "/CN=cat-mouse"
```

正式的证书同理，换成 `certs/server.key` + `certs/server.crt` 即可。

另外：

- 首次定位要连续两帧落在 30 米内才采用，避免浏览器用 Wi-Fi / IP 定位给出的一条「假位置」直接把玩家放到几公里外；
- 位置突然跳出 40 米以上时，先当成漂移，连续两帧都在新位置才承认是真人移动；
- 地图上会画出自己的精度圈，一眼能看出「这个点到底有多可信」；
- 服务端同样会丢弃精度 > 60 m 的坐标，只刷心跳不动位置。

所以如果你在室内、地下室或 PC 浏览器上看到「定位不准」，那不是 bug，是它在拒绝一个错的位置。走到室外空旷处，等状态变成「定位正常 / 精准」再开始。

> PC 上想测试玩法，用管理员建房时的「🧪 总测试」：那是双摇杆操控台，不依赖真实 GPS。

---

## 画活动范围

**没有任何默认场地，范围完全由房主画。**

1. 房主建房后进入「房间设置 → 活动范围」；
2. 两种画法：
   - **📍 以我为中心**：站在范围中心，输入边长（100–3000 米），一键生成方形范围；
   - **✏️ 圈定边界**：在地图上逐点点击，画任意多边形（3–120 个点，面积 0.02–50 km²）；
3. 保存后会写入 `data/area.json`，**下次开房自动复用**，换场地再重画即可；
4. 第一次开房如果还没画过，系统会用房主当前位置自动生成 400×400 米方形范围，保证能直接开玩。

圈外不刷道具、不算有效位置，界面会提示「你已离开活动范围」。

想让水面 / 林地不刷道具，可以在 `data/area.json` 里补 `water` / `green` 多边形（结构见 [data/README.md](data/README.md)），完全可选。

---

## 准备阶段：鼠先躲 + 猫的出发圈

开局不是所有人一起冲，而是**鼠先散开**：

- 房主可设「老鼠先躲」时长：**0–15 分钟，默认 5 分钟**；填 0 就直接开跑；
- 准备阶段鼠可以自由跑位、能看见猫的位置，但**不能偷油**，猫也**不能抓人**；
- 猫被限制在一个**出发圈**里（默认半径 **90 米**，以房主开局位置为圆心）：圈内正常显示，**圈外整片压黑**，圈线是暖金色；
- 猫把摇杆推到圈边缘时，位置会被**夹回圈内**，不会真的跑出去；同时弹红色横幅提示：

  > ⛔ 准备阶段不能离开出发圈
  > 猫必须待在圈内，等老鼠躲好（还有 N 秒）才能出发

  反复撞圈会累计次数，第二次起变成「⛔ 第 N 次越界 · 请遵守规则」，圈线同步闪红 + 手机震两下。

  > 5 秒内连撞只算一次，避免走路抖动刷屏。

- 倒计时是**逐秒**跳的（服务端下发剩余秒数，前端本地 tick，不受手机与服务器时钟偏差影响）；时间一到，横幅变「猫队已出发」，圈和黑幕一起消失。

---

## 玩法速览

- **猫**：在结束前抓完全部鼠。进入抓捕半径后点对方头像即可抓捕，被抓的鼠出局或掉一条命。抓到场上最后一只鼠**直接判猫胜**，不会再「等一下」。
- **鼠**：在结束前偷满指定油量，并且终场至少 1 只鼠活着。油不够，鼠活着也算猫赢。
- **黄油**：靠近 25 米内自动开始偷，走出范围暂停、回来继续；多人同块会协同加速（边际递减）。修油进度**会保存**，中途走开不清零。
- **道具**：隐身斗篷、狩猎本能、额外生命按个人刷新，位置受边界、安全锚点和相互间距约束。
- **终局**：偷满阈值进入**狂暴终局**（基础 5 分钟，按剩余时间追加，最长 10 分钟），猫抓捕半径 +10 米、抓捕无冷却，额外生命失效。
- **分钱**：结算先算每个人的总分 —— `表现分 × 角色权重 + 基础 20 分 + 胜方 30 分`，再按「个人总分 ÷ 本池总分」切奖金。**队内分高的人一定拿得多**，不会被低分高系数反超。

完整规则、技能与道具参数见 [docs/游戏规则.md](docs/游戏规则.md)。

---

## 角色一览

### 🐱 猫（5 种）

<table>
<tr>
<th width="88">头像</th>
<th width="104">角色</th>
<th align="left">一句话</th>
</tr>
<tr>
<td align="center"><img src="docs/avatars/clone.png" width="64" alt="分身猫"></td>
<td><strong>分身猫</strong></td>
<td>放一只假猫自动追最近的鼠，同一只鼠累计命中 3 次扣 1 条命，还能抢奶酪、破坏鼠的技能贮备</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/nightmare.png" width="64" alt="梦魇猫"></td>
<td><strong>梦魇猫</strong></td>
<td>把视野圈外的地图压暗，圈内一切正常；自己视野 150 m、其他人 100 m</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/mao.png" width="64" alt="破坏猫"></td>
<td><strong>破坏猫</strong></td>
<td>站在黄油旁边把油点砸了，被破坏的油偷油减半，鼠要停下来修</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/trap.png" width="64" alt="陷阱猫"></td>
<td><strong>陷阱猫</strong></td>
<td>地上撒鼠夹，10 米内自动触发锁死；被标记的鼠抓捕半径扩大到 50 米</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/laser.png" width="64" alt="激光猫"></td>
<td><strong>激光猫</strong></td>
<td>跑满 1.5 km 蓄力，拖摇杆划一条 600 米光束，前段命中直接扣命</td>
</tr>
</table>

### 🐭 鼠（6 种）

<table>
<tr>
<th width="88">头像</th>
<th width="104">角色</th>
<th align="left">一句话</th>
</tr>
<tr>
<td align="center"><img src="docs/avatars/white.png" width="64" alt="小白鼠"></td>
<td><strong>小白鼠</strong></td>
<td>吃自己的奶酪，解锁 8 秒乱跳逃生，落点自动避开猫</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/shy.png" width="64" alt="胆小鼠"></td>
<td><strong>胆小鼠</strong></td>
<td>以自己为圆心的隐身圈，猫进圈才看得见你</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/engineer.png" width="64" alt="工程鼠"></td>
<td><strong>工程鼠</strong></td>
<td>偷油翻倍、全队加成，搬空一块就开无敌盾（免疫激光，但只有 1 条命）</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/southern.png" width="64" alt="拳击鼠"></td>
<td><strong>拳击鼠</strong></td>
<td>跑满 1.5 km，一拳让 100 米内的猫 30 秒不能攻击</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/toy.png" width="64" alt="玩具鼠"></td>
<td><strong>玩具鼠</strong></td>
<td>放一只 4 分钟的假老鼠骗猫，只有鼠方能看到「假」字角标</td>
</tr>
<tr>
<td align="center"><img src="docs/avatars/king.png" width="64" alt="鼠王"></td>
<td><strong>鼠王</strong></td>
<td>三条命，庇护 60 米内队友；阵亡后全鼠失去额外生命、偷油减速 30%（持续 5 分钟）</td>
</tr>
</table>

### 🎁 开局道具

<table>
<tr>
<th width="62">图标</th>
<th width="108">道具</th>
<th width="96">谁会刷</th>
<th align="left">效果</th>
</tr>
<tr>
<td align="center"><img src="public/assets/item-cloak.webp" width="40" alt="隐身斗篷"></td>
<td>隐身斗篷</td>
<td>猫鼠通用</td>
<td>短时间隐身，对方看不见</td>
</tr>
<tr>
<td align="center"><img src="public/assets/item-life.webp" width="40" alt="额外生命"></td>
<td>额外生命</td>
<td>仅鼠</td>
<td>多 1 条命，<strong>狂暴终局失效</strong></td>
</tr>
<tr>
<td align="center"><img src="public/assets/item-hunt.webp" width="40" alt="狩猎本能"></td>
<td>狩猎本能</td>
<td>仅猫</td>
<td>一段时间内抓捕半径翻倍；破坏猫完成破坏额外获得一个</td>
</tr>
</table>

地图上同种道具最多同时 2 个、不同种可叠加，任意两个至少相距 200 米，走近 25 米自动拾取。

---

## 房主设置速查

| 设置项 | 说明 |
| --- | --- |
| **猫的数量 / 鼠的数量** | 猫 0–12（0 = 全鼠，仅大厅预览）、鼠 1–49，猫 + 鼠 ≤ 50；点角色卡就能加人，重复点会叠加 |
| **猫 > 5 只时放开同种限制** | 猫数设到 **6 只及以上**会自动取消「每种猫只能 1 只」，同种猫可以多只（大团建 / 多猫对局用） |
| **游戏时长** | 5–240 分钟 |
| **老鼠先躲** | 0–15 分钟，默认 5；填 0 = 不躲直接开跑 |
| **初始奖金** | 默认 3 元起，结算按总分占比切分 |
| **中途加入** | **允许观战**（默认）：开局后进房的人自动变观战，不参赛、不交费、不分钱；**关闭**：本局开始后新人进不来，下局恢复。大厅预置、对局中改也立刻生效 |
| **鼠 / 猫隐身次数** | 两个**独立**设置，默认鼠 2 次、猫 3 次，可设 1–9 次 |
| **抓捕半径** | 默认 20 米，可调 |
| **UI 透明度** | 默认 0.5：只有 UI 块背景半透，图标和文字始终不透明 |

> 所有数值都能在管理员后台 `/api/admin/tune` 热调，不影响正在进行的对局。

---

## 配置项

全部走环境变量，仓库里不含任何密钥。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3443`（HTTPS）/ `3000`（HTTP） | 监听端口 |
| `ADMIN_USER` | `admin` | 管理员账号 |
| `ADMIN_PASS` | 每次启动随机生成并打印 | 管理员密码，**生产环境务必显式设置** |
| `AREA_LAT` / `AREA_LNG` | 空 | 还没画范围时的兜底中心（正常不用设） |
| `AREA_SIZE` | `400` | 还没画范围时的兜底边长（米） |
| `AREA_NAME` | `活动范围` | 界面上显示的范围名称 |
| `PUBLIC_URL` | 空 | 对外访问地址，用于首页二维码 / 分享链接 |
| `SSE_GZIP` | 关 | 设 `1` 时对 SSE 流做 gzip，弱网更省流量 |
| `LOBBY_AUTO_CLOSE_MS` | 30 分钟 | 大厅没人开局多久自动关房 |
| `HOST_GONE_AUTO_CLOSE_MS` | 20 分钟 | 房主离线多久自动关房 |

证书放在 `certs/server.crt`、`certs/server.key`（自签或正式证书都行）；**没有证书时服务会自动退回 HTTP 模式**，PC 上看界面没问题，手机端会因为非安全上下文拿不到定位。

---

## 部署到公有服务器

任何能跑 Node 的机器都行（1 核 1G 够小局；45 人同房实测在 2 核 2G 上很轻松）。systemd 示例：

```ini
# /etc/systemd/system/catmouse.service
[Unit]
Description=Cat & Mouse
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/catmouse
Environment=PORT=3443
Environment=ADMIN_USER=host
Environment=ADMIN_PASS=换成你的强密码
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now catmouse
curl -k https://127.0.0.1:3443/api/health   # {"ok":true,...}
```

要点：

- **必须 HTTPS**，否则手机不给定位；
- 想做域名 + 正规证书就用 Nginx / Caddy 反代到 3443，记得对 `/api/stream` 关掉缓冲：

  ```nginx
  location /api/stream {
      proxy_pass https://127.0.0.1:3443;
      proxy_buffering off;
      proxy_read_timeout 3600s;
  }
  ```

- 不要在代码或仓库里写死服务器 IP、域名、密码、证书私钥；
- `data/` 里是运行时数据（账号、激活码、范围、战绩），备份它就等于备份了整个站点状态。

---

## 目录结构

```text
.
├── server.js            # HTTP/HTTPS 服务、房间与游戏状态机、SSE 广播、测试局、Excel 导出
├── abilities.js         # 角色技能与道具逻辑：抓捕判定、技能结算、黄油修复
├── roles.js             # 11 种角色定义、默认参数、可调数值表（纯数据）
├── xlsx.js              # 零依赖 xlsx 生成（战绩导出）
├── public/
│   ├── index.html       # 单页界面（大厅 / 选角 / 游戏 / 结算 / 规则）
│   └── assets/
│       ├── app.js       # 前端：地图、定位、房间、游戏 HUD、战报
│       ├── app.css      # 视觉系统
│       ├── roles/       # 11 个角色立绘
│       └── vendor/      # 本地打包的 Leaflet / QRCode
├── data/                # 运行时数据（area.json、激活码等，不入库）
├── certs/               # 自签证书（私钥不入库）
├── docs/
│   ├── 游戏规则.md
│   ├── avatars/         # README 用的圆形角色头像
│   └── screenshots/
├── LICENSE
└── package.json
```

> 另有可选的 `landcover.js`：某片场地「水面 / 山体」的栅格掩膜，用来避免道具刷到水里。它包含具体坐标，**没有放进仓库**；缺这个文件时服务照常运行，只是不做栅格过滤（可以用 `data/area.json` 里的 `water` / `green` 多边形替代）。

---

## 常见问题

**Q：手机上一直显示「定位不准 ±xx m」？**
A：说明当前拿到的是网络定位（室内、地下、PC 浏览器常见）。走到室外空旷处，等精度收敛到 30 米内；确认用的是 `https://`。

**Q：房间能开，但大家的位置都在画面外？**
A：活动范围还没画，或者画的不是大家实际站的地方。房主用「📍 以我为中心」重画一次即可。

**Q：准备阶段猫为什么走不出去？**
A：这是规则，不是 bug。鼠先躲的几分钟里猫只能在出发圈内等，越界会被夹回并提示「请遵守规则」。不想有这个阶段就把「老鼠先躲」设成 0。

**Q：想改抓捕半径 / 时长 / 隐身次数？**
A：都在房间设置里，房主可实时改；鼠和猫的隐身次数是**两个独立设置**，互不影响。

**Q：为什么重启服务房间就没了？**
A：房间状态全在内存里，一局一小时的活动型设计，不落盘；`data/` 里的范围、激活码会保留。

**Q：管理员密码是多少？**
A：仓库里没有默认密码。不设 `ADMIN_PASS` 时每次启动随机生成一个并打印在控制台；生产环境请显式设置。

---

## 更新日志

**v1.0（当前）**
- 准备阶段新增**猫的出发圈**：圈外压黑、越界夹回、红色「请遵守规则」警告 + 圈线闪红 + 震动
- 准备阶段倒计时改为**逐秒**跳动，以服务端剩余秒数为基准，不受手机与服务器时钟偏差影响
- 「老鼠先躲」时长可设 **0–15 分钟**（测试局可精确到秒），填 0 = 不躲
- 房主设置新增**「中途加入」**开关（允许观战 / 关闭），大厅预置、对局中即时生效
- 猫数设到 **6 只及以上**时自动放开「每种猫只能 1 只」，同种猫可多只
- 人机不再抢占真人已选的角色，冲突时明确提示「某某已被 XXX 选走」
- 奖金改为**按总分占比**分配（表现分 × 角色权重 + 基础 20 + 胜方 30），低分不再靠高系数反超
- 猫抓掉场上最后一只鼠**直接判猫胜**，不再拦截这次抓捕
- 鼠王阵亡改为「全鼠失去额外生命 + 偷油 -30% / 5 分钟」，不提前终局
- 破坏猫技能冷却默认 **2 分钟**；修油进度累计保存，走开不清零
- 默认 UI 透明度 0.5：只有块背景半透，图标与文字不透明
- 修复：测试局推猫摇杆越圈时报「服务器暂时处理失败」（`const` 变量二次赋值崩溃）

---

## 免责声明

- 本项目是**开源的游戏程序**，不提供任何场地的使用权或活动组织服务；在哪玩、能不能玩，由组织者和参与者自行确认并遵守当地法律法规及场地管理规定。
- 参与者应遵守场地方规则和交通法规，对自己的行为及随身财物负责。因个人违规、危险动作、酒后或身体不适参与、擅自脱离活动范围造成的意外，组织者与开发维护者不承担超出法律规定之外的责任。
- 请勿在马路、水域、施工区域、轨道等危险地点设置活动范围。
- 地图底图用的是公开瓦片服务，**仅供学习与自娱自乐**；对外商业化请换成有正式授权的底图。角色立绘等素材版权归各自权利人所有。
- 定位数据仅用于本局游戏内的位置同步，保存在你自己部署的服务器上，不会上传到任何第三方。
- 紧急医疗请拨 120；遇到治安问题请直接拨打 110。

---

## 许可

[MIT](LICENSE) © 2026 LJ
