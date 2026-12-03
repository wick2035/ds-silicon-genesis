<h1 align="center">大肥鱼 · 生命空间</h1>

<p align="center">
  <img src="vendor/dsh-pet/assets/farm/plant.gif" width="116" alt="大肥鱼捧着秧苗播种">
  <img src="vendor/dsh-pet/assets/farm/water.gif" width="116" alt="大肥鱼提起水壶浇水">
  <img src="vendor/dsh-pet/assets/farm/harvest.gif" width="116" alt="大肥鱼抱起收好的稻穗">
</p>

<p align="center"><strong>一只住在 Windows 桌面上的 AI 蓝鲸娘。爱吃白饭，也会自己种。</strong></p>

<p align="center">
  <a href="https://github.com/wick2035/ds-silicon-genesis/archive/refs/heads/main.zip"><strong>下载源码 ZIP</strong></a> ·
  <a href="PUBLIC_SETUP.md">Windows 部署指南</a> ·
  <a href="docs/gameplay-and-maintenance.md">玩法手册</a>
</p>

大肥鱼最惦记的是下一碗白饭。她可以花饭钱买一碗，也可以攒够种子下田。雨水能替她浇田，收进米缸的生米还得下锅，等二十分钟才吃得上。等饭的时候，你可以摸摸她的头，问她今天忙了些什么。桌上发生的小事，以后聊天时她还有机会想起来。

## 和她一起过一天

| 去哪里 | 可以一起做什么 |
| --- | --- |
| **桌面** | 摸头、把她抱起来，或留一块地方让她玩。键鼠闲置两分钟后，她可能出来玩魔方、抛球，也可能继续发呆。 |
| **搬砖工地** | 和她约好搬几趟、付多少工钱，在「饭钱」里记下任务。看她搬完一趟，进度才加一趟，工钱由你结给她。 |
| **稻田** | 点「带她进田」，看她按天气浇水或施肥。攒够三个达标日就能收割，收成最多能煮六碗饭。 |
| **聊天与日记** | 聊聊刚才发生的事，晚上再翻她的日记。同一次搬砖，工地记下她走了几趟，日记里可以留下她当时的感受。 |

接入 QQ 机器人后，也能在私聊或群里遇见同一只大肥鱼。她能认出绑定的人，在群里可以接一句话，也可以旁听。平时想让她安静待着，在「生命空间」暂停自主活动即可，你仍然可以找她聊天。

## 下载与运行

**下载前先确认存档。** 当前提供 Windows 源码版。要把她养在自己的桌面上，需要一份可迁移的旧桌宠档案，或一份由本项目导出的生命存档。第一次来、手头没有存档，也可以下载源码、查看角色动画并完成构建。

1. **获取源码。** 点击上方「下载源码 ZIP」并解压，或运行 `git clone https://github.com/wick2035/ds-silicon-genesis.git`。
2. **构建项目。** 安装 Node.js 24 和 npm，在含有 `package.json` 的目录打开 PowerShell，运行下方两条命令。

   ```powershell
   npm ci
   npm run build
   ```

3. **准备运行环境并启动。** 按部署指南准备 PostgreSQL、目录内的 Node、Electron 和 Python 3.11，填入自己的模型服务配置与角色配置。迁移或恢复存档后，双击 `启动大肥鱼.cmd`。[完整步骤与配置示例](PUBLIC_SETUP.md)

生命存档保存在你配置的 PostgreSQL 中。模型服务按服务商规则计费，游戏里的「饭钱」是模拟货币。启用百炼向量检索时，聊天文本和查询会发送到对应服务。[记忆检索与数据流向](docs/memory-retrieval.md)

## 深入了解

- **她怎么决定下一步做什么？** 身体、心情、预算和近期经历共同影响她能做的选择。[认知机制](docs/cognition-foundation.md)
- **她怎么记住某一天？** 日记会把当时的感受和发言关联到具体经历。[日记与来源](docs/diary-recovery.md)
- **怎么接入 QQ、备份或换电脑？** 玩法手册保留了配对、数据切换、导出与恢复命令。[玩法与维护笔记](docs/gameplay-and-maintenance.md)
- **想复用代码或角色素材？** 桌宠基于 PC2005-cloud 的 dsh-pet，各组件与素材的来源和许可分别列出。[第三方组件与素材说明](THIRD_PARTY_NOTICES.md)
