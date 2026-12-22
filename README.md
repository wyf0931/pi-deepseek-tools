# DeepSeek Tools MCP

在本机把 DeepSeek 的网页搜索、网页抓取、OCR、语音合成和语音转写接入支持 stdio MCP 的 Agent。Agent 启动本地 Node.js 子进程，子进程通过 HTTPS 调用 DeepSeek API。无需部署、开放端口或常驻服务。

## 快速运行

无需克隆仓库，可以直接通过 GitHub 运行（需要 Node.js 22 或更新版本）：

```sh
npx -y github:wyf0931/pi-deepseek-tools
```

MCP 客户端配置可使用 `command: "npx"`、`args: ["-y", "github:wyf0931/pi-deepseek-tools"]`，并通过环境变量 `DEEPSEEK_API_KEY` 或下方的用户级 `.env` 文件提供密钥。

## 安装

需要 Node.js 22 或更新版本。在仓库目录运行：

```sh
npm ci
node -p 'process.execPath'
node -p 'require("node:path").resolve("server.js")'
```

下面的 `/ABS/NODE` 和 `/ABS/SERVER.js` 分别替换为后两条命令输出的绝对路径。绝对路径也适用于通过 GUI 启动、没有加载 shell PATH 的客户端。

## 配一次 API Key

优先读取进程环境变量 `DEEPSEEK_API_KEY`。如果 MCP 客户端没有传递此变量，Server 会读取同一个用户级配置文件 `~/.config/deepseek-tools-mcp/.env`。这样多个 Agent 的配置里都只需要启动命令。

```sh
mkdir -p ~/.config/deepseek-tools-mcp
(umask 077; touch ~/.config/deepseek-tools-mcp/.env)
${EDITOR:-vi} ~/.config/deepseek-tools-mcp/.env
```

在文件中填入：

```dotenv
DEEPSEEK_API_KEY=你的DeepSeek_API_Key
```

## 接入 Agent

### Pi

如果当前版本提供原生 MCP，使用：

```sh
pi mcp add deepseek-tools -- /ABS/NODE /ABS/SERVER.js
```

如果当前版本没有 `pi mcp add`，运行 `pi install npm:pi-mcp-adapter`，再将 [通用 JSON 配置](#通用-json-配置) 合并到 `~/.config/mcp/mcp.json`。启动 Pi 后可用 `/mcp-adapter` 查看连接和工具。[Pi MCP Adapter 文档](https://github.com/nicobailon/pi-mcp-adapter)

### Codex CLI

```sh
codex mcp add deepseek-tools -- /ABS/NODE /ABS/SERVER.js
codex mcp list
```

大文件 OCR 可能超过客户端默认调用超时。可在 `~/.codex/config.toml` 中已有的 `[mcp_servers.deepseek-tools]` 表内设置 `tool_timeout_sec = 200`。[Codex MCP 文档](https://developers.openai.com/codex/mcp)

### Claude Code

```sh
claude mcp add --transport stdio --scope user deepseek-tools -- /ABS/NODE /ABS/SERVER.js
claude mcp list
```

Claude Desktop 可把 [通用 JSON 配置](#通用-json-配置) 合并到开发者设置中的 MCP 配置文件。[Claude Code MCP 文档](https://code.claude.com/docs/en/mcp) · [Claude Desktop 本地 MCP 文档](https://modelcontextprotocol.io/docs/develop/connect-local-servers)

### DeepSeek Harness（dsh）

把下面的条目合并到 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 的顶层列表。默认 `DSH_HOME` 为 `~/.dsh`，`<profile>` 使用实际启动的 profile，例如 `web` 或 `headless`。

```yaml
- insert:
    - id: mcp-deepseek-tools
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: deepseek-tools
        transport: stdio
        command: /ABS/NODE
        args: [/ABS/SERVER.js]
```

[dsh MCP 配置示例](https://github.com/dshworks/howto-dsh/blob/main/start/coming-from-claude-code.md)

### Hermes Agent

合并到 `~/.hermes/config.yaml` 的 `mcp_servers`，然后重新启动 Hermes。

```yaml
mcp_servers:
  deepseek-tools:
    command: /ABS/NODE
    args: [/ABS/SERVER.js]
```

[Hermes MCP 文档](https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp)

### 通用 JSON 配置

```json
{
  "mcpServers": {
    "deepseek-tools": {
      "command": "/ABS/NODE",
      "args": ["/ABS/SERVER.js"]
    }
  }
}
```

## 工具

| 工具 | 参数示例 | 返回结果 |
| --- | --- | --- |
| [`deepseek_search`](https://api-docs.deepseek.com/zh-cn/api/search.md) | `{"query":"DeepSeek API","count":5}` | 排序后的结果、链接和摘要。可选 `need_content` 获取正文 |
| [`deepseek_fetch`](https://api-docs.deepseek.com/zh-cn/api/fetch.md) | `{"url":"https://api-docs.deepseek.com/"}` | 标题和 Markdown 正文 |
| [`deepseek_ocr`](https://api-docs.deepseek.com/zh-cn/api/ocr.md) | `{"file_path":"/path/to/scan.pdf"}` | 按页识别结果。默认 `text_recognition`，可选 `rich_layout_recognition` |
| [`deepseek_tts`](https://api-docs.deepseek.com/zh-cn/api/tts.md) | `{"text":"你好，欢迎使用 DeepSeek","voice_id":"stella"}` | 本机音频文件的绝对路径和大小。默认 WAV，可选 PCM |
| [`deepseek_asr`](https://api-docs.deepseek.com/zh-cn/api/asr.md) | `{"file_path":"/path/to/speech.wav"}` | 转写文本和时长 |

OCR 支持最大 100 MiB 的 PDF、Word、PowerPoint 和图片。ASR 支持最大 8 MiB、最长 120 秒的 16 位 PCM WAV 或 Ogg Opus。两者都会把指定文件发送给 DeepSeek。TTS 使用整段文本的 HTTP 接口，把音频保存到系统临时目录中的独立子目录，调用方可按返回的路径读取或移动文件。

安装后可在 Agent 里说「用 DeepSeek 搜索 Node.js 官方文档，取前两条并给我链接」，或者用 MCP Inspector 检查工具列表：

```sh
npx -y @modelcontextprotocol/inspector --cli /ABS/NODE /ABS/SERVER.js --method tools/list
```
