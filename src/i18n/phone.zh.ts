import type { PhoneWords } from "./phone.en";

/** 手机上的 Feynest，在设置里。 */
export const phoneWords: PhoneWords = {
  title: "手机上的 Feynest",
  subtitle: "用 Feynest iPhone 应用和工作台的经理对话，戴不戴眼镜都可以。这台 Mac 和你的手机之间的对话是加密的。",
  enable: "手机访问",
  enableDesc: "让你在这里配对的手机读写经理的对话，并回答它们的问题。打开之前一直关闭。",
  relay: {
    off: "已关闭",
    signed_out: "登录 Feynest 后才能连接手机",
    connecting: "正在连接",
    live: "可以连接手机",
    error: "连不上中转服务。登录或重新打开 Feynest 时会再试。",
  },
  pair: "配对手机",
  pairDesc: "在 iPhone 上打开 Feynest，用同一个账号登录，然后输入这个代码。",
  pairExpires: (minutes) => `代码还能用 ${minutes} 分钟，只能用一次。`,
  cancel: "取消",
  devices: "已配对的手机",
  noDevices: "还没有配对的手机。",
  pairedOn: (date) => `${date} 配对`,
  lastSeen: (date) => `最近在线 ${date}`,
  remove: "移除",
  removeConfirm: (name) => `移除 ${name}？再次配对之前它连不上这台 Mac。`,
  rules: "在手机上，权限只能允许一次，不能永久允许。删除、推送到 main、部署、付款、给别人发消息和密钥需要面容 ID。权限模式只能在这里改。",
};
