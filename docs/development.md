# 开发与验证

## 核心概念

| 概念                       | 职责                                     | 不负责                         |
| -------------------------- | ---------------------------------------- | ------------------------------ |
| Command / Receipt          | 一批操作、到期、逐步结果、部分完成       | 频道业务、窗口布局             |
| ControlService             | 统一提交、查询、去重、取消               | HTTP、MCP SDK 或 Anelf 协议    |
| DesktopSettings            | 桌宠偏好、修订校验和变更通知             | IPC、MCP 和窗口                |
| McpAccess                  | 本机与局域网授权、启停和会话状态         | 对话身份和技能                 |
| ConnectionService          | 对话配置、连接和状态同步                 | 桌面控制授权                   |
| ActionDriver               | 执行动作，取消后返回真实结果             | 另建队列或去重表               |
| PresentationChannel        | 交付执行与取消，匹配确认，重置失联执行器 | 模型资源                       |
| ModelSession               | 模型激活、动作时段、环境行为恢复、释放   | 网络会话、原生窗口             |
| BehaviorPreset             | 根据交互信号选择语义行为，提供通用反馈   | 自行发命令、控制通信或改写皮肤 |
| SkinLoader / ModelRenderer | 将具体模型映射为通用动作并显示           | 通用协议、上层业务             |
| ModelSourceProvider        | 发现及只读打开外部资源                   | 占有或删除外部模型             |

行为是“何时回应”，动作是“播放什么”；比如 `drag` 可以映射到任意模型动作。名为 `move` 的模型动作只播放动画，`action:move` 才改变桌面位置。

## 目录和依赖

```text
src/
  protocol/                 命令、呈现消息、模型能力
  runtime/                  唯一控制器、回执日志、呈现驱动、模型激活校验
  model/                    模型契约、资源来源契约、会话与注册表
  behavior/                 行为契约、注册表、映射输入
  components/
    png/                    PNG 配置、加载与帧播放
    live2d/                 Cubism 配置、加载、绘制、音频、模型库适配
  behaviors/
    idle/ touch/ drag/ drop/ move/ talk/ emotion/
                             各自的行为选择与轻量反馈
  application/              桌宠偏好和接入授权，不依赖窗口或传输
  storage/                  偏好文件的原子替换，不依赖窗口或传输
  transports/               通用 HTTP、MCP、stdio 和 MCP 扩展注册点
  integrations/desktop/     MCP 桌面偏好、窗口、模型库、更新与授权工具
  integrations/anelf/        Anelf HTTP/SSE、配置、会话、技能引导、MCP 工具
    ui/                     Anelf 表单与技能安装说明
  skins/                    皮肤存储、资源白名单、模型库、行为偏好
  composition/              模型、来源、行为与构建资源的注册入口
  host/                     Electron 组合入口、窗口、IPC、输入穿透和存储路径
  contracts/                桌面应用契约、通用频道状态、更新状态
  renderer/
    components/             模型显示与静态缩略图
    pet/                    呈现执行器、气泡、手势、行为适配
      wheel/                轮盘组件、布局与样式
    panel/                  外观、行为编辑、连接容器、回执与更新界面
  updates/                  产品更新业务
```

`protocol/runtime/model/behavior` 是通用核心，不引用 Electron、React、Anelf、具体模型/行为组件或产品存储。模型组件相互独立，行为组件只引用行为契约。通用传输层不引用 Anelf；业务工具通过 `McpExtension` 注入。ESLint 与 `tests/architecture.test.ts` 自动检查这些边界。

`contracts/client.ts` 是当前桌面产品的组合契约，因此会包含 Anelf 配置和更新状态；它不是通用核心接口，核心也不引用它。新增产品功能不应为方便而进入 `runtime/`。现在只有一种对话业务接入，不额外维护一套没有实现需求的万能频道框架。

## 执行链路

```text
HTTP / MCP → ControlService → Controller → ActionDriver
                                 ↓              ↓
                              Journal     PresentationDriver
                                                ↓ PresentationChannel
                                           Electron IPC
                                                ↓
                                  PetEngine → ModelSession → ModelInstance
                                                             PNG / Live2D
```

控制器唯一负责队列、来源、去重、期限和部分完成。MCP 的 SDK 取消、消息协议取消、前端停止都进入既有取消链路。模型组件先停止效果、语音和资源任务，再回传取消；失联且无法确认时返回 unknown，不假报成功。切换皮肤生成新的 revision，拒绝旧版本的新动作；重试旧批次仍先返回已有回执。

Anelf HTTP 频道属于 `integrations/anelf/`：它处理会话历史、SSE 重连、技能字段和远端停止，把话语转换成呈现命令。它不解析正文里的动作 JSON。Agent 的动作由关联 MCP 调用同一控制器；回执留在工具调用内。

### 配置与入口

`transports/mcp.ts` 只注册动作与回执工具。`host/main.ts` 装配桌面、对话和接入授权三个扩展。面板 IPC 与 MCP 使用相同的应用服务，避免在传输层复制配置或拼接窗口事件。

- `contracts/desktop.ts` 保存桌面变更契约。`application/desktop-settings.ts` 校验同一补丁的所有字段，分存储原子替换，后续写入失败时尝试恢复前面的修改。该补偿机制不承诺断电时跨文件事务。大小、声音和行为变更保持模型版本，切换模型时重新激活。大小和行为调整只推送变化的字段。面板和桌宠同时核对形象 ID 及模型版本，忽略已过期的调整。
- `storage/replace-file.ts` 统一偏好写入。在目标目录独占创建临时文件，写完同步后再替换目标，失败时清理临时文件。频道设置先校验并保存成功，再按需断开旧连接。显式保存的屏幕和位置由 `host/desktop.ts` 管理，普通动画只更新实时位置。
- `host/desktop-operations.ts` 与 `host/appearance.ts` 承接窗口、模型库、文件选择与更新。`integrations/desktop/` 只暴露允许的操作，模型来源用编号，避免发送目录路径。需要本机确认的操作在用户选择后重新核对目标与取消信号。
- `integrations/anelf/connection.ts` 统一对话配置和连接，`integrations/anelf/mcp.ts` 负责参数和工具说明。目标变化清理旧对话并重置共享选择。频道业务以外的代码无需理解会话和技能协议。
- `application/mcp-access.ts` 管理授权。随机值按用途与本机控制凭据生成独立专用地址。持久化成功后才允许新连接。`host/mcp-access.ts` 提供网卡、证书、存储与剪贴板。`transports/http.ts` 为局域网单独构造仅含 MCP 的路由。`transports/mcp-http.ts` 按入口隔离会话，先认证再解析请求体，撤销时清理进行中的调用。单独终止一个会话会关闭该会话内等待回执的请求，其他会话继续运行。
- 桌面设置、频道、接入权限各自携带修订号。读状态不会修改修订号。模型版本、对话标识和 MCP 会话 ID 的生命周期各自独立。面板更改同步到工具，同一目标上未提交的编辑遇到冲突时应让用户决定。

### 回执持久化与面板更新

- `Journal` 保留版本 1 的 JSON 格式。更新整条记录时替换对象，未变的记录复用 UTF-8 编码。受理、非末步完成、终态各自刷新并原子替换文件。进入执行但尚无结果时，运行态在内存即时可见，磁盘仍可为受理态。重启会把两种未确认的状态都恢复为 `unknown`。
- 多个排队批次在一次取消中共同持久化。执行中的命令仍等待呈现端确认。停止操作直接查找实际任务，独立于面板的列表长度。
- `host/view-state.ts` 在面板查看回执时合并短时间内的更新。首次读取和重新显示时发送摘要，顺序变化时附带行号列表，普通进度更新只发送变化行。行号仅在本次进程有效，不暴露内部来源标识。展开详情后按行读取回答，复制时由宿主核对当前记录。
- 面板为未完成任务预留位置，其余位置按受理顺序展示最近记录，总数最多 100 条。搜索覆盖整个列表，初始只渲染 20 条。已展开的回答和详情不进入搜索文本。

## 交互和编辑生命周期

- `usePetGestures` 区分单击、双击、拖动与头部抚摸。抚摸有阈值和冷却；pointercancel、失去捕获或窗口失焦都会释放拖动状态。
- `host/pet-drag.ts` 在拖动期间读取系统 DIP 坐标，按鼠标所在显示器切换工作区。抓取点使用模型内的比例坐标，跨屏、负坐标和不同缩放比例共用同一计算；释放时提交最后位置，失焦、隐藏或渲染进程退出时停止采样。模型组件无需处理显示器。
- `shared/hit-region.ts` 从不透明像素行计算经过变换的可见轮廓，PNG 与 Live2D 共用现有掩码。开始拖动或执行 `move` 时记录轮廓，通过 `PetPlacement` 在宿主与界面间传递；移动范围以角色像素为准，透明画布可以越出屏幕。待机动画不反复改变位置基准，换肤会清除旧轮廓。
- `shared/geometry.ts` 将归一化位置映射到可见轮廓的活动范围；气泡、轮盘和面板贴近角色轮廓并单独留在工作区内。控件在打开或收到展示指令时记录轮廓，不改变角色移动基准，避免打断 AI 移动或随待机动画抖动。气泡位置转换由布局函数统一处理。屏幕布局变化调整当前窗口，只有托盘的移动操作跟随鼠标切屏。
- `BehaviorRegistry` 根据优先级选取当前行为；每个预设的说明和反馈放在自己的目录。界面信号与模型动作通过映射连接，不在页面中按模型类型分支。
- `useBehavior` 将反馈交给 `BehaviorFeedback` 管理 Web Animations，从当前姿态接入下一段反馈，放下后恢复待机循环；过期的过渡回调不能重启旧动作。短暂行为按绑定动作的时长结束，开始拖动会清除先前的触摸脉冲。有对应非静态模型动作时抑制外层变形，显式 perform 期间也不叠加环境反馈。系统减少动态效果设置会关闭通用动画。
- `ModelSession` 管理环境动作，映射改变时就地更新。正在执行的 perform 不受修改映射影响，结束后恢复最新环境行为。
- `PetWheel` 使用固定尺寸，按屏幕边缘选择位置；支持方向键、Enter、Esc。点击轮盘的聊天直接转入气泡，不反复失焦。
- 原生面板只在从隐藏状态打开时靠近角色定位。缩放和修改行为不重新打开、移动或调整面板。显示器变更只将面板限制在可用区域。
- `usePointerRegions` 只测量角色、可见气泡和轮盘，几何位置或不透明像素变化时才发送区域，静止状态不重复传送掩码。空白桌面继续穿透；原生拖动捕获有超时，退出仍等待执行回执后再销毁窗口。
- 模型库展开后才检索。面板与 MCP 共用进行中的扫描，增删来源和后续扫描依次执行，等待中的操作可以取消。主动发现来源的请求会在普通扫描后继续执行。
- 外观预览固定大小且静音，不受桌面比例影响。连接页高级字段和技能说明默认折叠。
- 拖动时 `useDragTilt` 用抓取点作为旋转中心，按水平速度和屏幕边距限制倾角。自定义动画和减少动态效果设置优先。待机时点击区域以最后一次已发布的位置为基准，在每轴四分之一物理像素内合并轻微变换。模型掩码变化和控件区域始终精确更新。窗口移动、调整尺寸或重新显示时重读系统坐标。
- `shared/reply-text.ts` 只对最终回复按纯文本分段。未闭合的代码块保留原文，超出片段上限时整条按原文显示。复制代码时宿主通过当前连接版本、消息编号和片段索引从已脱敏的会话重新读取内容。

## 存储边界

沿用原 `settings.json` 和 `appearance.json` 格式，不迁移旧数据。行为覆盖单独原子写入 `data/behaviors.json`，按皮肤 ID 隔离；恢复默认只删除覆盖项。不存在的旧动作不会进入有效映射，外部资源恢复后原覆盖仍可使用。

用户皮肤与模型引用在 `data/skins/`。Steam、WPK 或原生模型源不写入、不删除。模型来源配置保存在 `model-library.json`。运行数据、测试模型、截图、构建目录均不提交。

## 扩展入口

1. **模型类型**：在 `components/<type>/` 实现 SkinLoader、ModelRenderer；装配处注册。组件可自行提供 ModelSourceProvider 和 assets.json。见[前端接口](frontends.md)。
2. **行为预设**：在 `behaviors/<name>/` 实现 BehaviorPreset，加入 `composition/behaviors.ts`。说明、选择条件、优先级和反馈在同目录；界面与能力列表自动发现。见[行为扩展](behaviors.md)。
3. **通信入口**：消费 ControlService，不调用 Controller 私有状态，不维护平行执行队列；业务协议转换放在 `integrations/<name>/`。
4. **前端平台**：Unity 等可实现 PresentationChannel / ActionDriver；不必引用 React、DOM 反馈或 Cubism Web 组件。
5. **MCP 业务工具**：通过 McpExtension 注入已有认证服务，继续传播 SDK AbortSignal。不要把产品配置加入通用动作协议。

## 发布版本

日常优化、问题修复和兼容现有使用方式的功能完善，默认只递增版本号末位。例如从 `0.3.0` 到 `0.3.1`，下一次常规迭代为 `0.3.2`。只有明确安排较大版本升级时才调整前两位。程序版本以 `package.json` 为准，发布标签使用 `v<版本>`，安装包、发布说明和应用内更新都应指向同一版本。

## 验证命令

```sh
pnpm check
pnpm format:check
pnpm test:e2e
```

`check` 执行类型检查、依赖边界、单元/传输测试与源码构建。E2E 启动隔离 Electron 实例，覆盖轮盘、触摸/拖动、固定编辑窗口、行为映射、断连、取消、部分回执、进程恢复、旧 PNG 皮肤和屏幕边缘布局，不修改实际安装数据。

E2E 会显示并操作真实桌面窗口。运行前关闭同项目的开发实例，避免多个悬浮窗口叠加引发输入接管；测试结束后再启动日常使用实例。

可选真实模型验证（设置为本地资源）：

```powershell
$env:EMBODIED_LIVE2D_FIXTURE = '本地原生 Live2D runtime 目录'
$env:EMBODIED_WPK_FIXTURE = '本地导出的模型.wpk'
$env:EMBODIED_VIEWEREX_FIXTURE = 'D:/SteamLibrary/steamapps/common/Live2DViewerEX'
pnpm test:e2e
```

测试实际 Cubism 绘制、动作、音频节点停止和切换。素材不随程序发布。

Anelf 真实 HTTP/HTTPS 契约夹具复制必要源文件到隔离目录，不加载原项目凭据、记忆或数据库。需要具备主项目依赖的 Python 环境：

```powershell
$env:PYTHONDONTWRITEBYTECODE = '1'
python tests/fixtures/anelf_channel.py --source E:/ELFProgram/AnelfAgent --output "$PWD/.build/anelf-contract"
```

另一个终端设置 `ANELF_FIXTURE=.build/anelf-contract/ready.json` 和 `NODE_EXTRA_CA_CERTS=.build/anelf-contract/test-cert.pem` 的绝对路径后运行 E2E。夹具使用确定性代理验证频道、技能标签及 MCP 关联，不是模型回答质量测试；HTTPS 只信任临时测试证书，不关闭证书校验。夹具五分钟后退出，也可创建输出目录中的 `stop` 文件结束。

打包程序可通过 `EMBODIED_EXECUTABLE` 指定后运行同一套 E2E；安装、覆盖和卸载测试另见[安装文档](installation.md)。普通功能验证不需要打包。

`EMBODIED_DATA_DIR` 指定隔离数据目录，`EMBODIED_PORT=0` 自动选择空闲端口。`EMBODIED_TEST=1` 仅用于自动化诊断，生产默认端口为 46187。
