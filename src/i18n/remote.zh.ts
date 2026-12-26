import type { RemoteWords } from "./remote.en";

/** 在你其他 Mac 和主机上的工作台。 */
export const remoteWords: RemoteWords = {
  section: "其他主机",
  state: { connecting: "正在连接", online: "在线", asleep: "休眠中", offline: "连不上中转服务" },
  dev: "开发版",
  noWorkdesks: "那边还没有工作台",
  notShared: "它没有向这台 Mac 开放工作台",
  waiting: (n) => `${n} 个问题等你回答`,
  on: (host) => `在 ${host} 上`,
  away: (host) => `${host} 休眠了或连不上。这里是它最后发来的内容，恢复后才能继续操作。`,
  lookOnly: (host) => `${host} 只允许这台 Mac 查看，不能派活。`,
  view: "显示内容",
  tabs: { chat: "对话", agents: "代理", tasks: "任务", artifacts: "成果" },
  loading: "正在获取…",
  noChat: "这里还没有对话。选一个代理，或启动一个。",
  noMessages: "还没有消息。",
  terminalAgent: (host) => `这个代理在终端里运行，请在 ${host} 上查看。`,
  openInChat: "用对话打开",
  working: "工作中",
  message: (name) => `给 ${name} 发消息`,
  send: "发送",
  stop: "停止",
  step: (name, n) => (n > 1 ? `${name} 等 ${n} 步` : name),
  thought: "思考",
  compacted: "较早的消息已汇总",
  stopped: "已停止",
  failed: "这一轮失败了",
  noAgents: "这个工作台里没有代理。",
  manager: "经理",
  closed: "已关闭",
  idle: "空闲",
  newAgent: "启动代理",
  agent: "代理",
  folder: "文件夹",
  start: "启动",
  allowOnce: "允许一次",
  deny: "拒绝",
  risky: (host) => `允许这一项需要面容 ID。请在 iPhone 或 ${host} 上操作。`,
  secret: (host) => `这里需要填写密钥，请在 ${host} 上回答。`,
  answer: "回答",
  yourAnswer: "你的回答",
  noTasks: "任务板上没有任务。",
  back: "返回",
  newTask: "新任务",
  addTask: "添加",
  startTask: "开始",
  reply: "回复",
  markDone: "标为完成",
  reopen: "重新打开",
  doneWhen: "完成条件",
  report: "报告",
  parts: (done, total) => `${total} 部分中的 ${done} 部分`,
  noArtifacts: "这个工作台里没有成果。",
  noPreview: (host) => `没有可显示的预览，请在 ${host} 上打开。`,
  refusal: (code, host) => {
    switch (code) {
      case "unreachable":
        return `${host} 没有回应。再次发送前，请先到那边确认。`;
      case "unknown_host":
        return `${host} 已不再连接这台 Mac。`;
      case "not_granted":
        return `${host} 不允许这台 Mac 这样做。可以在 ${host} 的手机设置里更改。`;
      case "ask_gone":
        return "已经回答过了。";
      case "risky_needs_face_id":
        return `允许这一项需要面容 ID。请在 iPhone 或 ${host} 上操作。`;
      case "secret_answer_on_mac":
        return `这里需要填写密钥，请在 ${host} 上回答。`;
      case "not_running":
        return "那个代理没有在运行。";
      case "not_a_chat":
        return `那个代理在终端里运行，请在 ${host} 上查看。`;
      case "unknown_manager":
      case "unknown_workdesk":
      case "unknown_folder":
      case "unknown_task":
      case "unknown_artifact":
        return `${host} 上已经没有它了。`;
      case "too_long":
        return "消息太长了。";
      case "unsupported":
        return `请先更新 ${host} 上的 Feynest。`;
      case "too_old":
        return `这台 Mac 和 ${host} 的时钟相差太多。`;
      default:
        return `${host} 没能完成。`;
    }
  },
};
