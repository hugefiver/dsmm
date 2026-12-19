import Schema from "@deepseek-ai/schemastery";

export const permissionRuleForm: Schema = Schema.object({
  id: Schema.string(),
  action: Schema.union(["allow", "ask", "deny"]),
  match: Schema.union([
    Schema.object({ kind: Schema.const("outside-read"), path: Schema.string(), scope: Schema.union(["exact", "tree"]) }),
    Schema.object({ kind: Schema.const("shell"), executable: Schema.string(), command: Schema.string(), workingDirectory: Schema.string() }),
    Schema.object({ kind: Schema.union(["webSearch", "webFetch"]) })
  ]),
  source: Schema.union([
    Schema.object({ kind: Schema.const("operator"), sessionId: Schema.string(), savedAt: Schema.number() }),
    Schema.object({ kind: Schema.const("user-import"), label: Schema.string() })
  ]),
  revision: Schema.number(),
  revoked: Schema.boolean()
});

const descriptions: Record<string, [string, string]> = {
  modules: ["Modules", "模块"],
  deepwork: ["Deepwork module", "Deepwork 模块"],
  defaultActive: ["Start new sessions in Deepwork. Clear to inherit.", "新会话默认开启 Deepwork，清除后继承上层设置。"],
  locale: ["Agent language for new sessions", "新会话的 Agent 语言"],
  rootModelPolicy: ["Initial model: Host (native) or role (configured)", "初始模型：宿主默认（native）或角色配置（configured）"],
  modelParameters: ["Model parameters", "模型参数"],
  passthrough: ["Send custom parameters. Turn off to use Host defaults.", "透传自定义参数，关闭后使用宿主默认值。"],
  modeName: ["Deepwork command name without /", "Deepwork 命令名，不含 /"],
  promptOrder: ["Deepwork prompt order", "Deepwork 提示词顺序"],
  section: ["Replace the Deepwork prompt after restart", "重启后替换 Deepwork 提示词"],
  workflow: ["Workflow and reviews", "工作流与审查"],
  policy: ["Risk-based or legacy workflow", "按风险选择流程或使用旧版流程"],
  strictGates: ["Enforce legacy workflow gates", "严格执行旧版流程关卡"],
  reviewCap: ["Legacy review limit", "旧版流程审查次数上限"],
  finalReviewPolicy: ["Legacy final review policy", "旧版流程最终审查策略"],
  subagents: ["Delegation and background runs", "子代理委派与后台执行"],
  toolTopology: ["Separate tools per role or shared tools with parameters", "每个角色单独使用工具，或共用带参数的工具"],
  allowRouteOverride: ["Allow per-call model or effort overrides", "允许单次委派指定模型或推理强度"],
  enableRunInBackground: ["Allow background delegation", "允许后台委派"],
  forceBackground: ["Always run in the background, even if not requested", "所有委派强制后台执行，优先于后台开关"],
  backgroundMode: ["Finish after one run or allow follow-ups", "单次执行或允许继续对话"],
  maxDepth: ["Maximum delegation depth within Host limits", "宿主限制内的最大委派深度"],
  nativeModelRouting: ["Native subagent model routing", "原生子代理模型路由"],
  orchestratorEnabled: ["Apply routing to the Orchestrator", "将路由应用于编排器"],
  encourageSubagent: ["Encourage delegation of independent tasks", "鼓励委派独立任务"],
  skills: ["Choose available skills", "选择可用技能"],
  roles: ["Choose available roles. New roles may require a restart.", "选择可用角色，新增角色可能需要重启。"],
  roleRouting: ["Model routes by role ID", "按角色 ID 设置模型路由"],
  primary: ["Primary provider and model", "首选提供商和模型"],
  levels: ["Model or effort by invocation level", "按调用档位指定模型或推理强度"],
  fallbackRoutes: ["Fallback routes in order of use", "按尝试顺序排列的备用路由"],
  runtimePolicy: ["Routing and retry policy", "路由与重试策略"],
  strategy: ["Keep the initial route or switch on rate limits", "锁定初始路由或在限流时切换"],
  rateLimit: ["Rate-limit retries and route switches", "限流重试与路由切换"],
  maxRetries: ["Retries on the same route", "同一路由的重试上限"],
  initialDelayMs: ["First delay (ms)", "首次等待时间（毫秒）"],
  maxDelayMs: ["Maximum delay per retry (ms)", "单次等待上限（毫秒）"],
  maxTotalDelayMs: ["Total wait limit (ms)", "累计等待上限（毫秒）"],
  switchAfterRateLimits: ["Rate limits before switching", "切换前的限流次数"],
  maxSwitches: ["Maximum route switches", "路由切换次数上限"],
  enabled: ["Enable this feature", "启用此功能"],
  permissionControl: ["Permission controls are mounted at startup", "权限控制在启动时挂载"],
  outsideReads: ["Reads outside the workspace", "工作区外读取"],
  webSearch: ["Web search permissions", "网页搜索权限"],
  webFetch: ["Web page access permissions", "网页读取权限"],
  rule: ["Action for matching requests", "匹配请求的处理方式"],
  nativeCommands: ["Native shell command permissions", "原生终端命令权限"],
  entries: ["Command permission entries", "命令权限条目"],
  rules: ["Permission rules for this deployment", "此部署的权限规则"],
  guards: ["Safety and workflow checks", "安全与工作流检查"],
  scope: ["When to apply checks", "检查生效范围"],
  shellCommandSafety: ["Check shell commands", "检查终端命令"],
  gitWriteGuard: ["Ask before Git writes, deny them or disable this check", "Git 写入前询问、拒绝写入或关闭此检查"],
  gitWriteScope: ["Check all Git writes or only high-risk operations", "检查所有 Git 写入或仅检查高风险操作"],
  toolOutputTruncation: ["Limit inline tool output", "限制内联工具输出"],
  maxInlineBytes: ["Inline byte limit", "内联字节上限"],
  planFormatValidation: ["Check plan format", "校验计划格式"],
  questionLabelHelper: ["Question labels", "提问标签"],
  maxLabelChars: ["Characters per label", "每个标签的字符上限"],
  todoDisciplineHelper: ["Remind agents to update tasks", "提醒代理更新任务"],
  runtimeRecovery: ["Error recovery and idle continuation", "错误恢复与空闲续跑"],
  retryOnStatusCodes: ["Retry these HTTP statuses", "这些 HTTP 状态码触发重试"],
  retryOnCodes: ["Retry these error codes", "这些错误码触发重试"],
  maxFallbackAttempts: ["Maximum fallback attempts", "备用路由尝试次数上限"],
  idleContinuation: ["Continue unfinished work when idle", "空闲时继续未完成任务"],
  maxContinuations: ["Maximum continuations", "续跑次数上限"],
  prompt: ["Continuation prompt", "续跑提示词"],
  presets: ["Agent preset files", "代理预设文件"],
  materialize: ["Write presets to disk", "将预设写入磁盘"],
  root: ["Preset directory", "预设目录"],
  lsp: ["Language server (LSP)", "语言服务器（LSP）"],
  serverName: ["Server name", "服务器名称"],
  command: ["Startup command", "启动命令"],
  args: ["Command arguments", "命令参数"],
  cwd: ["Working directory", "工作目录"],
  env: ["Server environment variables", "服务器环境变量"],
  toolCallTimeoutMs: ["Tool timeout (ms)", "工具超时（毫秒）"],
  failOnStartupError: ["Stop loading if the server fails to start", "服务器启动失败时停止加载"],
};

export function describeNativeSettings(form: Schema): void {
  const fields = form.dict!;
  const { defaultActive, locale, rootModelPolicy, modelParameters, subagents, workflow, ...advanced } = fields;
  form.dict = { defaultActive, locale, rootModelPolicy, modelParameters, subagents, workflow, ...advanced };
  function describe(group: Schema): void {
    for (const [key, field] of Object.entries(group.dict!)) {
      const label = descriptions[key];
      if (label) field.meta.description = { en: label[0], zh: label[1] };
      if (field.type === "object" || field.type === "dict") {
        field.meta.collapse = field !== modelParameters;
        if (field.dict) describe(field);
        else if (field.inner?.dict) describe(field.inner);
      }
    }
  }
  describe(form);
}
