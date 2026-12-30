# 安装、升级与卸载

Windows x64 安装包为 `AnelfBodied-Setup-<版本>-x64.exe`。安装向导提供许可说明、安装目录选择和进度，安装完成可启动桌宠，并建立桌面、开始菜单快捷方式以及 Windows 应用卸载入口。

## 目录

```text
AnelfBodied/
  AnelfBodied.exe
  Uninstall AnelfBodied.exe
  resources/                 程序与内置资源
  locales/                   桌面运行时语言资源
  docs/                      协议、安装和二次开发说明
  skills/anelfbodied-control/ AI 操作 Skill 与分层参考文档
  installation.ini           安装目录身份标记
  data/
    settings.json            频道设置与加密凭据
    mcp-access.json          专用地址授权随机值、局域网偏好
    sound.json               静音状态和上次音量
    placement.json           手动位置与屏幕
    appearance.json          皮肤和缩放偏好
    behaviors.json           按皮肤隔离的行为覆盖
    model-library.json       只读模型库来源
    control-token            本机控制凭据
    connection.json          本机控制连接信息
    receipts.json            有界命令回执与去重记录
    skins/                   自定义皮肤与目录说明
      example-anelf/         可直接选择和修改的示例皮肤
    cache/                   Electron 会话与缓存
    logs/                    有界运行日志
    crashes/                 异常转储
    updates/                 一份更新包、校验信息与临时下载
```

本机手动认证配置与专用地址使用独立入口。`control-token` 和 `connection.json` 含本机控制凭据，请妥善保管整个数据目录。启用过局域网时重启后会尝试恢复原地址，建议在更换设备或共享电脑前先停用。[接入与撤销说明](mcp-connection.md)。

Electron 还可能在 `data/` 中保存自己的本地状态文件。安装器使用当前用户模式，不要求管理员权限；请选择当前用户可写的目录。运行目录不可写时明确报错，不切换到 AppData。安装与卸载过程中操作系统会使用临时文件；快捷方式和卸载注册项属于 Windows 的正常集成，卸载时会移除。

开发运行默认使用项目根目录的 `data/`；`EMBODIED_DATA_DIR` 仅供开发、测试或明确的数据重定向。显式重定向到安装目录之外的数据不归卸载器删除。此前开发版本的 AppData 文件及其他独立副本不属于本次安装，不自动读取或清理。

## 升级

连接面板的“应用与更新”提供“检查更新 → 下载更新 → 重启并升级”。只读取本项目 GitHub Releases 的正式 Windows x64 版本；显示下载字节数与进度，支持取消，完成后校验 SHA-256。点击升级前会再次校验文件，退出前等待当前动作取消和下载句柄关闭，再运行安装器并重启。

更新包只保留一份，下载中断或取消会清理临时文件。新版本启动后清理已用的更新包；文件尚被安装器占用时短暂重试。不会自动下载或在用户未点击时退出升级。

也可关闭桌宠后直接运行新安装包。两种方式都使用原安装目录，保留 `data/` 中的凭据、皮肤和回执。示例皮肤直接安装到 `data/skins/example-anelf/`；目录已经存在时不覆盖，保留修改过的图片和清单。安装目录不会混入构建或测试时的数据。

发布新版本需在项目 GitHub Release 中上传 `AnelfBodied-Setup-<版本>-x64.exe`，版本号与程序一致。更新器使用 [GitHub 提供的资源 SHA-256](https://docs.github.com/en/rest/releases/assets) 校验，缺少校验或地址不匹配时拒绝下载。没有新发布版本时明确显示当前状态，不修改任何配置。

## 卸载与数据保留

在 Windows 设置的应用列表中卸载 AnelfBodied，或运行安装目录里的卸载程序。

- 默认只删除程序文件、快捷方式以及安装器创建的卸载注册信息，保留安装目录下的 `data/`。安装到同一目录后可继续使用原配置、凭据和皮肤。
- 卸载向导中“同时删除用户数据”默认不勾选。勾选后才删除 `data/`，包括配置、缓存、日志、回执、更新包和自定义皮肤；此操作不可撤销。
- 不删除同目录中不属于安装包的其他文件；这种情况下目录会保留这些文件。
- 删除前检查安装标记、程序目录链接和文件占用。检查失败时停止，避免先删一部分程序文件；删除过程中出现错误也会报告失败。
- 覆盖安装中的自动卸载始终保留数据，不受卸载数据选项影响。

静默卸载 `"Uninstall AnelfBodied.exe" /S /currentuser` 同样保留数据。明确需要清空时追加 `/DELETEUSERDATA`，不使用 electron-builder 的 `--delete-app-data` 开关；本项目只负责当前安装目录内的数据，不清理其他副本。皮肤开发源素材仍建议另存备份。

## 验证

`pnpm run test:installer` 在项目 `.local/installer-smoke/` 下测试安装、启动、覆盖安装与卸载。为避免影响正式安装，检测到已有注册安装或同名快捷方式时停止。测试比较升级前后凭据、连接配置、皮肤偏好和编辑过的皮肤文件，验证应用内升级重启、占用文件中止、默认保留、重装恢复和勾选删除所用的清理路径，同时检查快捷方式、注册项、目录链接和无关文件边界。

`ANELFBODIED_BASELINE_INSTALLER` 可指定已发布的旧安装包，测试先安装旧包再覆盖到本次构建。CI 使用 `scripts/fetch-installer-baseline.ps1` 获取并校验最新正式发行包，验证实际升级链路。

本机已有正式安装时，先执行 `pnpm run pack`，再运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-installer.ps1 -Isolated`。此模式用同一程序包构建独立注册标识与快捷方式的测试安装器，不覆盖正式安装；验证本次构建的安装生命周期，不替代正式旧包升级测试。

`scripts/installer.mjs` 构建安装器并将成功的单个 EXE 放入 `release/`，其他打包产物留在 `.build/package/`。`scripts/after-pack.mjs` 在 `.build/nsis/` 生成示例皮肤清单及卸载文件清单；`build/installer.nsh` 负责安装流程，`uninstall-data.nsh` 负责数据选择与清理，`uninstall-checks.nsh` 负责删除前检查。卸载文件清单来自实际打包内容，避免手写文件列表与发行物不一致。定制保留 electron-builder 的标准安装器流程，使用其 [NSIS 扩展接口](https://www.electron.build/docs/nsis/)。
