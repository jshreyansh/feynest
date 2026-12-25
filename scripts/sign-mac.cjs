/* global require, module, __dirname, console */
/**
 * electron-builder's `mac.sign`: its own signing, except that the worker
 * daemon helper gets an identifier of its own and no entitlements.
 * electron-builder has one `entitlementsInherit` for everything inside the
 * app, which would hand the helper V8's JIT exceptions.
 */
const path = require("node:path");
const { createRequire } = require("node:module");

const WORKER_HELPER = path.join("Contents", "Resources", "worker-daemon", "feynest-worker-daemon");
const WORKER_HELPER_IDENTIFIER = "com.jshreyansh.feynest.worker-daemon";
const WORKER_HELPER_ENTITLEMENTS = path.join(__dirname, "..", "build", "entitlements.worker-daemon.plist");

/** Wraps electron-builder's per-file options, changing only the helper's. */
function optionsForFile(app, base) {
  const helper = path.join(app, WORKER_HELPER);
  return (file) => {
    const options = base ? base(file) : {};
    if (file !== helper) return options;
    return {
      ...options,
      entitlements: WORKER_HELPER_ENTITLEMENTS,
      hardenedRuntime: true,
      additionalArguments: [...(options.additionalArguments ?? []), "--identifier", WORKER_HELPER_IDENTIFIER],
    };
  };
}

async function sign(opts) {
  // The signing electron-builder does itself when there is no `mac.sign`.
  const fromBuilder = createRequire(require.resolve("electron-builder"));
  const { sign: builderSign } = fromBuilder("app-builder-lib/out/codeSign/macCodeSign");
  // With a custom `sign`, electron-builder leaves "no certificate" to us. An
  // ad-hoc signature is what it uses then, and Apple silicon needs one.
  if (!opts.identity) console.warn("no signing certificate found: signing ad hoc, for this machine only");
  await builderSign({ ...opts, identity: opts.identity || "-", optionsForFile: optionsForFile(opts.app, opts.optionsForFile) });
}

module.exports = { sign, optionsForFile, WORKER_HELPER_IDENTIFIER, WORKER_HELPER_ENTITLEMENTS };
