<div align="center">

<img src="public/assets/hero-redbrick.webp" alt="猫鼠游戏" width="720">

# 猫鼠游戏 · Cat &amp; Mouse

**一群人，一部手机，一片真实的场地。**

零依赖 Node.js 服务 · 手机 GPS 定位 · 5 猫 × 6 鼠 · 单房 50 人

![Node](https://img.shields.io/badge/Node.js-%3E%3D18-3c873a?logo=node.js&logoColor=white)
![deps](https://img.shields.io/badge/npm%20dependencies-0-blue)
![frontend](https://img.shields.io/badge/frontend-vanilla%20JS-f7df1e)
![license](https://img.shields.io/badge/license-MIT-green)

</div>

---

## 实机截图

<table width="100%">
<tr>
<td width="25%" align="center"><img src="docs/screenshots/01-nightmare-cat.png" width="100%" alt="梦魇猫的视野"></td>
<td width="25%" align="center"><img src="docs/screenshots/02-laser-cat.png" width="100%" alt="激光猫发射光束"></td>
<td width="25%" align="center"><img src="docs/screenshots/03-king-mouse.png" width="100%" alt="鼠王视角"></td>
<td width="25%" align="center"><img src="docs/screenshots/04-white-mouse.png" width="100%" alt="小白鼠视角"></td>
</tr>
<tr>
<td width="25%" align="center"><sub>梦魇猫 · 圈外压黑</sub></td>
<td width="25%" align="center"><sub>激光猫 · 600 米光束</sub></td>
<td width="25%" align="center"><sub>鼠王 · 三命 + 庇护</sub></td>
<td width="25%" align="center"><sub>小白鼠 · 奶酪点</sub></td>
</tr>
</table>

> 手机实机截图，390 × 844，跑的就是仓库里这份代码，不是设计稿。房间号与角色名是测试数据。

---

## 这是什么

把「猫抓老鼠」搬到真实场地上。组织者开一个房间，大家用手机浏览器扫码或输房间号进房，**地图上就是脚下的场地**，走多少路、绕哪栋楼，全是真的。

- 🐭 **鼠**：摸到黄油点偷油，活到时间结束，油还够——赢。
- 🐱 **猫**：在时间里把人抓光；抓不光，就靠破坏黄油拖慢进度。

不用装 App，不用注册，零依赖，一条 `node server.js` 就能开服。

---

## 一局怎么玩

| 阶段 | 发生什么 |
| --- | --- |
| **准备** | 鼠先散开跑位（默认 5 分钟），能偷看猫的位置但不能偷油；猫被锁在出发圈里，圈外一片黑，硬往外走会被夹回来 |
| **开跑** | 鼠靠近黄油 25 米自动开偷，多人同块协同加速；猫进入抓捕半径点头像抓人 |
| **终局** | 偷满阈值触发狂暴终局：猫抓捕半径 +10 米、取消冷却，额外生命失效，最多 10 分钟 |
| **结算** | 按「个人总分 ÷ 全场总分」分奖金，队里分高的人一定拿得多 |

**胜负**：猫抓光所有鼠 → 猫胜；时间到还有鼠活着且油量达标 → 鼠胜。油不够，鼠活着也算猫赢。

完整技能与数值见 [docs/游戏规则.md](docs/游戏规则.md)。

---

## 11 个角色，各有绝活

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
<td>吃自己的奶酪，解锁 6 秒乱跳逃生（中后期 9 秒），落点自动避开猫</td>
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

同种道具场上最多 2 个，任意两个至少相距 200 米，走近 25 米自动拾取。

---

## 快速开始

需要 **Node.js 18+**（推荐 20 LTS）。**不需要 `npm install`**。

```bash
git clone https://github.com/xiangzhongyang/cat-mouse.git
cd cat-mouse

node server.js --http     # 本机看界面：http://localhost:3000（仅调试）
node server.js            # 真机玩：https://本机IP:3443（必须先准备证书）
```

真机必须 HTTPS，否则手机浏览器不给定位。自签证书一条命令：

```bash
mkdir -p certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout certs/server.key -out certs/server.crt -subj "/CN=cat-mouse"
```

没有证书时服务会打印警告并退回 `http://本机IP:3000`，PC 上看界面没问题，手机上会一直「定位不准」。

启动后控制台会打印管理员账号和**本次启动的随机密码**——仓库里不存任何明文口令：

```bash
ADMIN_USER=host ADMIN_PASS='你自己的强密码' node server.js    # Linux / macOS
```

```powershell
$env:ADMIN_USER='host'; $env:ADMIN_PASS='你自己的强密码'; node server.js   # Windows
```

---

## 项目结构

```
cat-mouse/
├── server.js        后端全部逻辑：HTTPS/HTTP、SSE 实时推送、房间状态机、抓捕与偷油判定、结算分成
├── abilities.js     11 个角色的技能判定（服务端权威，前端只负责表现）
├── roles.js         角色文案、人数配额、评分权重，以及管理员可热调的数值表 TUNE_SPEC
├── xlsx.js          零依赖 XLSX 生成器，只服务战绩导出
├── public/          前端：index.html + assets/app.js + assets/app.css；Leaflet 与 qrcode 已内置，不连 CDN
├── docs/            游戏规则.md（完整数值）+ 角色头像 + 实机截图
└── data/            运行时数据（活动范围、账号、战绩），默认不入库，见 data/README.md
```

没有构建步骤：改完 `public/` 里的文件，刷新页面就是新版本。提交前跑一遍语法自检：

```bash
npm run check   # node --check 四个 js 入口，不装任何依赖
```

## 接口一览

| 路径 | 用途 |
| --- | --- |
| `/api/stream?room=房间号&id=玩家ID` | SSE 实时推送：位置、阶段、通知、结算 |
| `/api/health` | 健康检查：活跃房数、在线人数、运行时长，反代和监控都看它 |
| `/api/info` | 本机局域网地址、端口、`PUBLIC_URL`，首页二维码按它生成 |
| `/api/export/xlsx?code=房间号&adminToken=…` | 单房战绩导出，仅管理员 |
| `/api/admin/export-all?adminToken=…` | 全站房间汇总导出，仅管理员 |

---

## 场地怎么定

**仓库里没有任何默认场地**，范围完全由房主现场画。

1. 建房 → 房间设置 → 活动范围；
2. **📍 以我为中心**：站到场中央输边长（100–3000 米），一键出方形；或 **✏️ 圈定边界**：地图上逐点画多边形；
3. 保存后写进 `data/area.json`，下次开房自动复用；
4. 还没画过时，会用房主当前位置兜底生成 400 × 400 米，保证能直接开玩。

圈外不刷道具、不算有效位置。想让水面和林地不刷道具，可以在 `data/area.json` 里补 `water` / `green` 多边形（结构见 [data/README.md](data/README.md)），完全可选。

**猫的出发圈**：准备阶段以房主位置为圆心、半径 90 米，圈外压黑、圈线暖金，猫推摇杆到边缘会被夹回，并弹「⛔ 准备阶段不能离开出发圈」。反复撞圈升级成「第 N 次越界 · 请遵守规则」，圈线闪红 + 手机震动；5 秒内连撞只算一次。倒计时逐秒跳，时间到横幅变「猫队已出发」。

---

## 房主可以调什么

| 设置项 | 说明 |
| --- | --- |
| 猫 / 鼠数量 | 猫 0–12、鼠 1–49，合计 ≤ 50；点角色卡加人，重复点叠加 |
| 同种猫限制 | 猫数 **≥ 6** 时自动放开「每种猫只能 1 只」，适合大团建 |
| 游戏时长 | 5–240 分钟 |
| 老鼠先躲 | 0–15 分钟，默认 5；填 0 直接开跑 |
| 初始奖金 | 默认 3 元起，按总分占比切分 |
| 中途加入 | **允许观战**（默认）：开局后进房自动变观战，不参赛不分钱；关闭后本局锁门 |
| 隐身次数 | 鼠、猫各一个独立设置，默认 2 / 3，可设 1–9 |
| 抓捕半径 | 默认 20 米 |
| UI 透明度 | 默认 0.5，只有块背景半透，文字图标始终不透明 |

全部数值都能在管理员后台热调，不影响正在进行的对局。

---

## 配置项

全部走环境变量，仓库里不含任何密钥。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3443`（HTTPS）/ `3000`（HTTP） | 监听端口 |
| `ADMIN_USER` | `admin` | 管理员账号 |
| `ADMIN_PASS` | 每次启动随机生成并打印 | **生产环境务必显式设置** |
| `AREA_LAT` / `AREA_LNG` | 空 | 还没画范围时的兜底中心（正常不用设） |
| `AREA_SIZE` | `400` | 兜底范围边长（米） |
| `AREA_NAME` | `活动范围` | 界面显示的范围名称 |
| `PUBLIC_URL` | 空 | 对外地址，用于首页二维码与分享链接 |
| `SSE_GZIP` | 关 | 设 `1` 对 SSE 流做 gzip，弱网省流量 |
| `LOBBY_AUTO_CLOSE_MS` | 30 分钟 | 大厅无人开局多久关房 |
| `HOST_GONE_AUTO_CLOSE_MS` | 20 分钟 | 房主离线多久关房 |

---

## 部署到公网

1 核 1G 能带小局，45 人同房在 2 核 2G 上很轻松。systemd 示例：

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

用域名 + 正规证书就反向代理到 3443，注意对 SSE 关缓冲：

```nginx
location /api/stream {
    proxy_pass https://127.0.0.1:3443;
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

`data/` 里是运行时数据（账号、激活码、活动范围、战绩），备份它就等于备份了整个站点状态。别在代码或仓库里写死服务器 IP、域名、密码和证书私钥。

---

## 战绩导出

一局打完，成绩单直接导成 Excel，不用手抄：

- **单房两张表**：一张按「个人总分 ÷ 全场总分」列分成系数、实发奖金、嘉宾与 0 元标记；一张列名单与个人数据（抓捕、偷油、吃奶酪、出局时间）。
- **全站多张表**：在跑的房间 + 历史快照一起导出，分房间汇总、玩家明细、评分明细三张。
- 表是 `xlsx.js` 在内存里现拼的——没有 Excel 库、没有临时文件、没有第三方上传。

房间已经关了也能导，只要还在历史快照里。

---

## 常见问题

**手机上一直「定位不准 ±xx m」？**
拿到的是网络定位。走到室外空旷处等精度收敛到 30 米内，并确认用的是 `https://`。精度大于 60 米的坐标会被直接丢弃——宁可不动，也不把你丢到别处。

**房间能开，但大家的位置在画面外？**
活动范围还没画，或者画的位置不是大家站的地方。房主用「📍 以我为中心」重画一次。

**准备阶段猫为什么走不出去？**
这是规则。鼠先躲的那几分钟猫只能在出发圈里等。不想有这个阶段，把「老鼠先躲」设成 0。

**重启服务房间就没了？**
房间状态全在内存里，一局一小时的活动型设计，不落盘；`data/` 里的范围、激活码会保留。

**管理员密码是多少？**
仓库里没有默认密码。不设 `ADMIN_PASS` 时每次启动随机生成并打印在控制台。

---

## 免责声明

本项目是**开源的游戏程序**，不提供场地使用权，也不组织任何活动。在哪玩、能不能玩，由组织者和参与者自行确认并遵守当地法规与场地管理规定。

请勿在马路边、水域、施工区、轨道等危险地点设置活动范围；参与者对自己的行为和随身财物负责。地图底图使用公开瓦片服务，仅供学习与自娱自乐，商业化请替换为有正式授权的底图；角色立绘等素材版权归各自权利人所有。定位数据只在你自己的服务器上流转，不上传第三方。

紧急医疗请拨 120，治安问题请拨 110。

---

## 许可

[MIT](LICENSE) © 2026 LJ
