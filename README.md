# HTML Studio for Codex

HTML Studio 是一个运行在 Codex 内置浏览器中的本地 HTML 可视化协同编辑插件。它把文件型 HTML 页面渲染成可直接操作的画布，让人可以所见即所得地修改文字和常用样式，也让 AI 能通过自然语言直接修改 HTML、CSS 和 JavaScript 源码。

它适合汇报页、HTML 幻灯片、静态报告、仪表盘、落地页和轻量多页面项目。核心体验是：页面始终在 Codex 内可见，人和 AI 修改的是同一份本地源码。

## 主要能力

- **Codex 内置画布**：HTML 在 Codex 内置浏览器中渲染，不会跳转到外部浏览器。
- **所见即所得文字编辑**：双击标题、段落或安全的行内内容，在原位置放置光标并直接编辑。
- **画布优先交互**：选中元素后只显示轻量浮动工具栏，不常驻展示复杂属性面板。
- **常用格式调整**：支持粗体、斜体、下划线、对齐和文字颜色等常用操作。
- **图片替换**：可从本地选择 PNG、JPEG、GIF 或 WebP，自动写入项目资源目录并更新引用。
- **自然语言改源码**：直接说“把标题改成红色”或“删除这一行”，AI 会从项目源码理解并完成修改；不要求先在浏览器中定位元素。
- **统一撤销**：画布编辑和通过 HTML Studio 工具执行的 AI 源码修改都会进入同一份 Undo 历史。
- **无跳动画布**：普通文字编辑后台保存，不刷新当前画布；AI 或外部源码变化会先在隐藏画布加载并恢复位置，再切换显示。
- **多尺寸预览**：支持桌面、平板和手机宽度快速切换。
- **文件型页面项目**：支持关联 CSS、JavaScript、图片资源以及多个 HTML 页面。

## 使用效果

典型工作方式如下：

1. 把本地 `.html` 文件拖入 Codex，或告诉 Codex 文件的绝对路径。
2. 说“编辑这个页面/HTML”或“用 HTML Studio 打开这个页面”。
3. 在右侧内置浏览器中直接查看和编辑页面。
4. 简单文字修改可在画布中双击完成；复杂结构调整直接在对话中描述。
5. 如需恢复修改，使用画布顶部的 **Undo**。

自然语言示例：

```text
把整体标题改成红色
删除“存量 Agent 纳管”这一行
把有明确材料的项目状态统一改成“已上线一期”
合并这两个项目，并说明分期建设、暂未启动
```

当用户说“这个”“当前选中的元素”时，HTML Studio 才会使用浏览器选中项作为定位上下文；普通自然语言修改默认直接理解源码。

## 适用范围

当前版本优先支持：

- 单文件 HTML 页面；
- 带独立 CSS、JavaScript 和图片目录的页面项目；
- HTML 汇报材料和网页式幻灯片；
- 静态报告、仪表盘、活动页和轻量原型；
- 多个 HTML 页面组成的小型前端项目。

暂不把以下场景作为第一优先级：

- 依赖复杂后端服务的完整 Web 应用；
- 由前端框架在运行时大量动态生成的 DOM；
- 需要浏览器扩展权限或跨域登录态的页面；
- 对任意富文本 HTML 的无约束粘贴。

对于复杂结构、组件层级、脚本逻辑或全局样式修改，建议直接通过自然语言让 AI 修改源码。

## 安装与试用

### 环境要求

- Codex 桌面版；
- Node.js 20 或更高版本；
- Windows 为当前主要测试环境。

### 从源码准备

```powershell
git clone https://github.com/henryxuzimo/html-studio.git "$env:USERPROFILE\plugins\html-studio"
Set-Location "$env:USERPROFILE\plugins\html-studio"
npm ci
npm run build
npm test
```

随后在 Codex 中让 `plugin-creator` 将该本地插件注册到个人 marketplace，并安装 `html-studio@personal`。安装或升级后建议新建一个 Codex 任务，使新的 Skill 和 MCP 工具完整生效。

如果使用同事试用 ZIP，请完整解压后运行包内的 `安装-HTML-Studio.ps1`，再重新启动 Codex 或新建任务。

## 在 Codex 中调用

安装后可直接使用以下提示语：

```text
编辑这个页面/HTML
用 HTML Studio 打开 C:\path\to\index.html
在画布里打开当前项目的 index.html
```

HTML Studio 会启动一个随机本地端口，把编辑器页面打开在 Codex 内置浏览器中。预览默认使用安全模式；只有页面确实依赖外部网络资源或脚本时，才需要切换兼容模式。

## 工作原理

```mermaid
flowchart LR
    User[用户] --> Chat[Codex 对话]
    User --> Canvas[内置浏览器画布]
    Chat --> MCP[HTML Studio MCP]
    Canvas --> Bridge[页面编辑桥接脚本]
    MCP --> Session[项目会话与 Undo]
    Bridge --> Service[本地 HTTP 服务]
    Service --> Session
    Session --> Files[HTML / CSS / JS / 图片]
    Files --> Preview[安全预览]
    Preview --> Canvas
```

核心模块：

- `server/src/mcp-server.mjs`：向 Codex 暴露打开项目、读取编辑上下文、应用补丁和关闭项目等工具。
- `server/src/http-service.mjs`：提供编辑器页面、本地预览、鉴权、文件监听和可视化编辑接口。
- `server/src/project-session.mjs`：维护项目范围、变更历史、冲突检测和 Undo。
- `server/src/html-editing.mjs`：解析 HTML、生成稳定元素映射、注入画布桥接脚本，并安全写回元素内容或样式。
- `web/app.js`：管理画布、浮动工具栏、后台保存和双画布无感刷新。

## 安全设计

- 服务只监听随机的 `127.0.0.1` 本地端口。
- 编辑器会话使用随机访问令牌、受保护 Cookie 和 CSRF Token。
- 所有文件访问都限制在用户明确打开的项目根目录内。
- 默认安全预览通过 CSP 限制外部连接和不必要的页面能力。
- 行内 HTML 编辑只允许安全标签，并过滤事件处理器、危险 URL 和 HTML Studio 内部属性。
- 写入前会检查文件是否被外部修改，避免静默覆盖冲突。
- 图片上传限制为 PNG、JPEG、GIF、WebP，单文件最大 5 MB。

请只打开你信任的本地项目。切换到兼容模式后，页面可能加载外部脚本、样式或网络资源。

## 项目结构

```text
html-studio/
├─ .codex-plugin/plugin.json   # Codex 插件清单
├─ .mcp.json                   # MCP 服务配置
├─ skills/html-studio/         # 插件使用规则
├─ server/src/                 # MCP、本地服务和源码编辑逻辑
├─ server/dist/                # 可直接运行的构建产物
├─ web/                        # 编辑器界面
├─ tests/                      # 单元测试与集成测试
├─ scripts/build.mjs           # 构建脚本
├─ package.json
└─ README.md
```

## 本地开发

安装依赖：

```powershell
npm ci
```

运行测试：

```powershell
npm test
```

生成 MCP 服务构建产物：

```powershell
npm run build
```

以 stdio 模式启动 MCP 服务：

```powershell
npm start
```

项目使用原生 ESM，要求 Node.js 20+。服务端构建由 esbuild 完成；测试使用 Node.js Test Runner 和 Happy DOM。

## 测试覆盖

现有测试主要覆盖：

- 项目根目录和路径穿越防护；
- HTML 元素映射与安全编辑；
- 光标定位、无刷新保存和失败回滚；
- 快速连续编辑的顺序保存；
- 双画布刷新和滚动位置恢复；
- 外部文件变化监听；
- 图片替换与 Undo；
- AI 补丁应用、冲突检测和 MCP 工具契约；
- 中文路径、空格路径和多页面项目。

提交代码前请至少执行：

```powershell
npm test
npm run build
```

## 当前状态

HTML Studio 目前是面向真实 HTML 汇报和页面项目的早期试用版本，重点是验证“人在画布上直接改、AI 在源码中协同改”的工作方式。欢迎通过 Issue 反馈页面兼容性、编辑体验、撤销行为和动态 DOM 映射问题。
