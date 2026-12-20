// The phone app shares the wire protocol and the chat's working-line model
// with desktop Feynest, so Metro also watches those two folders of the repo.
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const root = path.resolve(__dirname, "../..");
const config = getDefaultConfig(__dirname);
config.watchFolders = [path.join(root, "shared"), path.join(root, "src/toolbar/chat")];
// Those files import only each other (and types), but if one ever imports a
// package, it comes from the app's node_modules first.
config.resolver.nodeModulesPaths = [path.join(__dirname, "node_modules")];
module.exports = config;
