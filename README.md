# DSMM

DSMM 是 DeepSeek Harness（DSH）的插件。它让不同 Agent 分工处理任务，给各个角色配置模型和备用模型，把常用设置保存成方案，也提供 Git 写操作等命令防护规则。

比如，让 Planner 拆解任务、Coding 写代码、Reviewer 检查结果，再由 Orchestrator 协调。各个角色可以用不同的模型，不必共用一套配置。

DSMM `0.4.20` 的开发 SDK 和 Desktop/Web 验收目标是 DSH `0.4.0-rc.1`，兼容 `0.3.0-rc.1` 至 `0.3.0-rc.5`。Desktop 使用自带运行时，独立命令行环境需要 Node.js `^24.22.3 || >=26.13.1`。详见[兼容性说明](docs/compatibility.md)。

使用 PTC 且需要向子代理传递原生工具权限的部署，请参阅[可选 PTC 接入说明](docs/compatibility.md#ptc-delegation)。

历史会话仅保守支持已有的原生读取和已验证的受限恢复路径，不承诺补齐旧版本行为或自动迁移。继续执行须满足当前身份与权限检查，历史批准不会恢复为当前授权。

- 源码仓库：[hugefiver/dsmm](https://github.com/hugefiver/dsmm)
- 安装来源：[npm (@dsmm/dsmm)](https://www.npmjs.com/package/@dsmm/dsmm)；发布资产：[GitHub Releases](https://github.com/hugefiver/dsmm/releases)

---

## 安装与升级

默认从 npmjs.org 安装和升级，即使旧版本来自本地 tarball 或 GitHub Release URL，也应切换到 npm 包名和版本。仅在用户明确要求离线或指定归档时使用 tarball；发布资产的完整性校验不要求用户从该资产安装。

### 初次安装

1. 打开 DeepSeek Harness Desktop，进入 **插件（Plugins）** 页面。
2. 点击 **添加插件（Add plugin）**，输入 `@dsmm/dsmm@0.4.20` 并确认。
3. 安装完成后，检查插件是否处于启用状态。如果界面提示需要重启，请按提示重启客户端。

Desktop 的插件由客户端自己管理。全局 npm 安装和独立 npm 版 `dsh` 命令不能替代这一步。

### 已有版本升级（Windows）

DSH Desktop 当前不支持在界面中用同名版本原位覆盖更新插件。受支持的升级方式如下：

1. 保存好正在进行的任务，**正常退出并完全关闭 DSH Desktop**。
2. 使用 Desktop 安装自带的命令行工具更新配置。以下示例适用于 Windows 默认安装路径（`%LOCALAPPDATA%\Programs\DeepSeek Harness\`）：
   ```powershell
   & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add @dsmm/dsmm@0.4.20 --save-exact --ignore-scripts --registry=https://registry.npmjs.org
   ```
   *若安装在自定义路径，请替换为对应的实际位置；非 Windows 系统请参考 Desktop 自身菜单或官方指引，不要混用非 Desktop 的独立 CLI 命令。*
3. 重新打开 DSH Desktop 即可加载新版本。

不要在任务还在运行时升级，也不要为升级手动删除配置。插件更新不保证正在运行的任务能继续执行。

如需外部 LSP，在 **插件 → DSMM** 中启用 `dsmm-lsp`。此项默认关闭；原先设置了 `lsp.enabled: true` 的用户升级后也需手动启用一次，已有连接参数会沿用。详见 [LSP 配置与工具](docs/lsp.md)。

---

## 启用 Deepwork

Deepwork 是 DSMM 提供的角色委派与模型路由工作流模块。

插件安装后，Deepwork 模块总开关默认开启，但新创建的普通会话默认不开启 Deepwork 模式。

使用 DSMM 角色调度时，请选择原生 Agent 预设中的 **DW Orchestrator**。普通原生预设启用 Deepwork 后，只增加通用工作指导、按需技能和适用的模型参数调整，保留原生身份、模型选择与委派方式。

- **在当前会话中开启**：在 Desktop/Web 中直接打开输入框左侧工具栏的 **DSMM** 原生下拉菜单（未提供工具栏插槽时回退到会话标题栏左侧），点击「启用 Deepwork」（英文界面为 Enable Deepwork）启用通用指导；点击「关闭 Deepwork」移除这层指导。在同一菜单中也可按子菜单切换预设方案、应用方案模型、控制原生子代理路由，以及查看只读会话状态速览。显式预设的角色身份与权限保持独立。
- **让新会话默认开启**：在预设方案配置中，将「默认 Deepwork 模式」（`defaultActive`）设置为启用。
- **模块总开关限制**：如果在插件部署配置中关闭了 Deepwork 模块总开关，会话菜单中将无法开启该模式；若界面提示需要重启，需重启客户端生效。

### 可选：清理审计

**DW Cleanup Auditor** 默认关闭。在 DSMM 全局配置或当前原生 Profile 的部署配置中合入以下字段，按提示重启宿主后，新建 **DW Orchestrator** 会话。可用 `/dsmm-status roles` 确认角色已可调用。

```json
{ "roles": { "dsmm-cleanup-auditor": true } }
```

Deepwork 只在较复杂的新功能实现后、交付前，或你明确要求排查这类问题时调度审计员。它只读检查过度设计、重复安全门禁、遗留临时文件和过期状态。主代理负责在授权范围内清理本任务的临时产物、同步进度与验证结果。只要求识别问题时，仅返回发现。

审计员优先使用自己的 `roleRouting.dsmm-cleanup-auditor.primary`，否则沿用已启用 Oracle 的主模型，再缺省则继承父模型。详见[角色与权限](docs/agent-presets.md#cleanup-audit)。

---

## 在 DSH Go 中使用

将 DSMM 安装到**实际运行 DSH 的主机和 profile**。例如，SSH 或 Remote 连接的服务使用 `web` 时，在该主机执行：

```sh
dsh plugin --profile web add @dsmm/dsmm@0.4.20 --save-exact --ignore-scripts --registry=https://registry.npmjs.org
```

重启对应服务并重新连接，选择 **DW Orchestrator** 使用角色委派。普通会话也能用 `/deepwork` 开启通用指导，`/deepwork off` 关闭；自定义了 `modeName` 时替换命令名。

**会话操作（命令兜底）**：在 Desktop/Web 中优先使用输入框工具栏的原生 **DSMM** 下拉菜单。在 DSH Go 或纯文本命令环境中，可在已打开的主会话中发送 `/dsmm`，从原生提问卡片选择开启或关闭 Deepwork、查看状态或了解配置范围。跳过不会更改设置。如果客户端没有接通提问服务，可直接输入 `/dsmm on`、`/dsmm off` 或 `/dsmm brief`。`/dsmm config` 显示配置入口和会话选项。如果原先把 `modeName` 设为 `dsmm`，请用 `/dsmm-status menu` 打开菜单，原有 `/dsmm` 仍用于开启模式。

本机或 SSH 主机提供兼容的 [Go Bridge](https://github.com/ccch1mneyyy/dsh-Go/blob/v2.1.2/docs/plugins/hosts.md) 时，可在支持 `composer.actions` 的客户端点击输入框旁的 **DSMM** 打开会话面板，也可从会话信息、长按会话的菜单或聊天页「插件」进入。Remote 中转不转发该面板，可使用上述命令。空白新对话可能只显示上次的命令列表，请先进入已有会话。

| 命令 | 查看内容 |
| --- | --- |
| `/dsmm-status brief` | 当前模式、角色、方案、模型、原生权限预设、常驻沙箱模式、审批策略和部署状态 |
| `/dsmm-status roles` | 当前会话可调用的角色、类别及档位 |
| `/dsmm-status routing` | 角色配置路由、最近实际请求、原生子代理路由开关、主动委派策略及来源、路由方案及作用域 |
| `/dsmm-status profiles` | 当前方案和可用的具名方案 |
| `/dsmm-status agents` | 当前根会话的直属子代理；没有在线状态时显示未知 |

**子代理**：调用中可用 `/dsmm agents` 查看正在运行的直属子代理及任务描述。调用返回后，点卡片上的角色和状态展开或收起任务、档位、路由来源、初始模型和实际观测到的模型及推理强度。卡片内容默认收起，外层工具行由 Go 控制。点「详情」查看原始参数和返回结果。后台回执只代表已接收任务。

### Remote 上切换当前会话方案（可选）

在提供中转的主机上，将[会话命令补丁](patches/go-commands.yml)的两项合并到 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 顶层列表，重启宿主并重新连接。已有 `dsmm` 补丁时把 `dsmmGoCommands: true` 合入同一项。该适配器承接原生 `commands` 服务，供受信任的交互式 Owner 使用。宿主须可写、监听 `127.0.0.1`，且未启用外部信任。停用时一并移除该标记和禁用原生 `commands` 的补丁，然后重启。

在空闲主会话中打开 `/dsmm` → **切换会话方案**，或直接发送命令。无需 Go Bridge，也无需启用下方的双层配置。未启用命令适配器时，仍可查看方案。

| 命令 | 操作 |
| --- | --- |
| `/dsmm profiles` | 查看当前方案和可用 ID，只读 |
| `/dsmm profile` | 打开选择菜单，跳过任一步即取消 |
| `/dsmm profile focus` | 应用 ID 为 `focus` 的方案，保留当前模型 |
| `/dsmm profile focus --model` | 同时尝试使用方案中当前角色的主模型 |
| `/dsmm profile --reset` | 恢复部署基线，保留当前模型 |

将 `focus` 换成已保存的方案 ID。如果 `modeName` 是 `dsmm`，用 `/dsmm-status profiles` 查看，用 `/dsmm-status menu profile focus` 等命令切换。切换只影响本会话，不改新会话的默认方案。方案提交后若选模未成功，方案仍然生效，可用 `/model` 查看或调整。断线后先用 `/dsmm-status brief` 确认当前状态。

### Remote 上的双层配置（可选，DSH 0.3.0-rc.4）

默认的 Go 插件表单只读写当前 Profile 的覆盖项，不显示 DSMM 自己合并的全局值。要通过 `ds-harness-remote` 在同一页编辑两层，请在实际提供中转的主机上启用适配器：

1. 确认目标 Profile 已加载 `@dsmm/dsmm` 和 `ds-harness-remote`，并使用官方 `settings-controller`。宿主必须监听 `127.0.0.1`、未信任外部主机且设置可写。
2. 将 [Go 设置控制器补丁](patches/go-settings-controller.yml) 的两项合并到 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 的顶层列表，保留已有配置。补丁会在现有 `dsmm` 根条目内挂载控制器，不再插入独立的 `@dsmm/dsmm/go-settings-controller` 条目。**启用后，该中转插件创建的可交互 Owner 连接可以修改同一 DSH Home 下所有 Profile 共用的 DSMM 全局设置。** 只在信任这些设备时启用。
3. 如果配置里已有旧版 `dsmm-go-settings-controller` 条目，先删除该条目，再使用新补丁；否则更新过程中仍会由旧条目触发一次缺包警告。
4. 完全重启对应的 DSH 宿主，重新连接 Go，进入「插件 → DSMM → 配置」。要恢复原生单层表单，移除上述两项并重启。

「全局设置」以内置默认值为基础；「当前 Profile」显示继承后的值，已覆盖的项标记为「已修改」。例如全局语言为简体中文，当前 Profile 可改成英语；清除这一项就恢复简体中文。分别修改或清除各层字段，不支持一次跨两层重置。遇到版本冲突时，请重新打开配置页再修改。若 `$DSH_HOME/cordis.patch.yml` 已接管 DSMM 的 `config`，适配器会拒绝将 Profile 修改写入共享补丁，请先在宿主上确认配置归属。

模型路由、命令内容、环境变量、路径、提示词和规则明细等仍在主机 Desktop/Web「设置 → DSMM 全局配置」编辑。未启用适配器时也可在该入口切换全局与 Profile。支持[网页面板](https://github.com/ccch1mneyyy/dsh-Go/blob/v2.1.2/docs/plugins/web-panels.md)的主机可从 Go 打开网页编辑器。

新会话使用更新后的配置，启动项变更需重启。具名方案的完整编辑仍使用 Desktop/Web 的 **Deepwork Profiles**。

### 可选：给 Remote 添加快捷操作

若主机允许 Go 通过 `workspaceFiles/read` 读取 `$DSH_HOME/dsh-go/ui.json`，可把以下快捷项合并到现有的 `composer.quickActions`，保留其他配置。命令名不带 `/`。

启用会话命令适配器后，可将第一项的 `args` 改为 `menu profile`，直接打开方案选择菜单。

```json
{
  "version": 1,
  "composer": {
    "quickActions": [
      { "label": "DSMM", "action": { "type": "command", "name": "dsmm-status", "args": "menu" } },
      { "label": "DW 状态", "action": { "type": "command", "name": "dsmm-status", "args": "brief" } },
      { "label": "角色", "action": { "type": "command", "name": "dsmm-status", "args": "roles" } },
      { "label": "路由", "action": { "type": "command", "name": "dsmm-status", "args": "routing" } },
      { "label": "开启 DW", "action": { "type": "command", "name": "deepwork" } },
      { "label": "关闭 DW", "action": { "type": "command", "name": "deepwork", "args": "off" } }
    ]
  }
}
```

---

## 原生团队协作

当 Host 提供 Agent Teams 时，团队模式和任务板由原生界面与服务管理。DSMM 保留原生任务修订、成员消息与生命周期，并让只读角色只读任务；任务归属和工作范围提示不会扩大执行权限。

支持的同树成员可以继续协作，创建者退出后也可在原权限上限内恢复工作。任务分配不会自动唤醒成员，需显式发送消息。使用方式和边界见 [Agent Teams](docs/agent-teams.md)。

---

## 配置与方案

### 两种配置范围

DSMM 包含两处相互独立的配置区域：

- **插件部署配置（Plugins → DSMM bundle config）**：用于管理全局部署或当前原生 profile 的覆盖项，包括模块开关、全局执行策略与防护设置。
- **具名预设方案（Settings → Deepwork Profiles）**：用于保存不同的工作流配置（如日常编码、深度审查等），每个方案拥有独立的角色模型路由与参数。

### 方案保存、设为默认与会话切换

在 **Settings → Deepwork Profiles** 中编辑方案时，请注意以下操作的区别：

- **保存方案（Save profile）**：仅将当前修改写入文件保存，不会自动改变正在运行的会话，也不会自动变成新建会话的默认方案。
- **设为未来默认（Set as future default）**：新建会话和重启后未手动选过方案的根会话使用这个默认值。手选过 A 的会话重启后读取最新版 A；明确选过部署基线的仍用基线。
- **在当前会话中应用方案（Apply profile to current session）**：在已有对话历史的原生会话中直接更换预设方案。
  - 会话必须处于真正空闲状态：无正在生成的回复、无排队输入、无待处理审批且无运行中的子任务。界面单独显示 `idle` 状态并不代表没有后台活动，需等待所有操作完全结束。
  - 切换成功后，已加载的子会话保留原配置。新委派以及之后重新加载的子会话跟随根会话的手选方案或基线，原有权限上限不变。
  - 已停止并完成收尾、或自然完成的会话可以直接切换。切换以当前会话及已加载子会话的实际状态为准；若仍有任务或其他操作进行中，结束后重试。保存方案和原生模型选择保持独立。
- **使用方案模型（Use profile model）**：对于有对应 DSMM 角色主模型的会话，把原生模型选择切换为方案中配置的主模型。保存或应用方案默认保留当前主模型。需要切换时，明确选择使用方案模型；之后仍可手动改选。操作期间如果又手动选择了模型，以较新的选择为准。

手选方案缺失、损坏或与部署不兼容时，会话暂用可用的默认方案；默认方案也不可用时，暂用部署基线。原选择不会被覆盖。修复后可在空闲时重新应用，或在下次重新加载会话时生效。

### 配置角色模型与参数

在方案编辑页点击「配置全部 Agent 模型」（Configure all Agent models），可以为各个角色配置：

- **主模型（Primary）**：该角色优先调用的服务商与模型。
- **推理强度与参数**：按模型支持的选项填写，例如 medium 或 high。不同模型接受的值可能不同，不能把同一组档位套在所有模型上。
- **备用路由（Fallback Routes）**：当主模型不可用时依次尝试的候选通道（最多支持 32 个备用路由）。

### 在 dsh-TUI 中使用

终端使用独立的适配基准：`@deepseek-harness-tui/dsh-tui` `0.21.3` 搭配 DSH `0.3.0-rc.2`。终端适配提供 `/dsmm` 操作菜单、简单设置和已保存方案的选择，不另做复杂配置编辑器。DSMM 必须加载在 TUI 实际使用的 profile 中，Desktop 中已安装的插件不会自动共用。

在 `/dsmm profiles` 中应用方案默认保留当前主模型。要一起切换，请选择使用方案模型；之后仍可用 `/model` 改选。若希望新根会话从角色配置的主模型启动，可将部署的 `rootModelPolicy` 设为 `configured`。具体版本要求、配置范围和联调限制见 [TUI 使用说明](docs/tui.md)。

---

## 权限和后台任务

- **Git 保护范围不是执行许可**：“所有写操作”和“仅高风险写操作”决定保护规则检查哪些 Git 操作；检查后是询问、禁止还是关闭保护，由对应设置决定。选择范围不代表自动执行或批准命令。
- **子任务不继承临时授权**：子任务被拒绝的操作不会自动继承父任务已获得的单次审批。
- **禁止审批时会直接拒绝**：如果原生会话的审批策略是 never，需要审批的操作会被拒绝，DSMM 不能替它放行。
- **额外目录**：DSH `0.4.0-rc.1` 可在原生工作区添加或移除目录。`workspace-write` 下，原生文件工具按当前会话的目录范围执行；移除后，下一回合不能再借此写入。Windows PowerShell 和终端不因此获得相同权限。只读角色和显式拒绝仍生效。详见[原生权限](docs/native-permissions.md#workspace-and-system-temp-modifications)。
- **任务等待与取消**：角色调用默认等待执行完成。若需后台异步执行，须在启动前完成配置，正在前台同步等待的任务无法中途切入后台；取消任务请使用原生的中断操作。

---

## 相关文档

需要了解具体设置时，可以继续阅读：

- [预设方案](docs/profiles.md)
- [插件设置](docs/settings-status.md)
- [模型与备用路由](docs/model-routing.md)
- [权限与审批](docs/native-permissions.md)

参与开发请看[测试说明](docs/testing.md)、[兼容性说明](docs/compatibility.md)和[维护指南](docs/maintenance.md)。

---

## 许可证与归属

本项目遵循 [Anti American AI Public License (AAAPL)](LICENSE)，版权所有 © 2026 Hugefiver。依赖库与第三方授权详情请见 [docs/maintenance.md](docs/maintenance.md)。
