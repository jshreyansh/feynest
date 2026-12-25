export interface AgyCloudLaunchOptions { projectRef?: string; prompt?: string }

/** Remote agents have a PTY surface only. Do not inject local bridge config. */
export function buildAgyCloudPtyLaunch(options: AgyCloudLaunchOptions) {
  return { args: ["--remote-agent", ...(options.projectRef ? ["--project", options.projectRef] : []),
    ...(options.prompt ? ["--prompt-interactive", options.prompt] : [])], env: {} as Record<string, string> };
}
