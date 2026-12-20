import type { PebbleName } from "./pebbleArt";

/**
 * Which Finder icon a file gets: one colour and one mark per kind, decided by
 * its extension. A dotfile with no other dot (".env", ".gitignore") is named
 * by what follows the dot.
 */
const BY_EXTENSION: Record<string, PebbleName> = {};
const add = (icon: PebbleName, exts: string) => {
  for (const ext of exts.split(" ")) BY_EXTENSION[ext] = icon;
};
add("fi_code", "ts tsx js jsx mjs cjs py rb go rs swift kt kts java c h cc cpp hpp cs php sh zsh bash fish css scss sass less html htm vue svelte astro sql lua dart scala ex exs zig");
add("fi_json", "json jsonc json5 yaml yml toml ini env xml plist lock conf config cfg properties editorconfig gitignore gitattributes npmrc nvmrc prettierrc eslintrc");
add("fi_md", "md mdx markdown txt text rtf log csv tsv rst adoc");
add("fi_image", "png jpg jpeg gif webp svg ico icns heic heif bmp tif tiff avif");
add("fi_pdf", "pdf");
add("fi_video", "mp4 mov m4v webm mkv avi");
add("fi_audio", "mp3 wav m4a aac flac ogg oga opus aif aiff");
add("fi_archive", "zip tar gz tgz bz2 xz 7z rar dmg pkg");

export function finderIconName(name: string, isDirectory: boolean, open = false): PebbleName {
  if (isDirectory) return open ? "fi_folder_open" : "fi_folder";
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "fi_file";
  const ext = name.slice(dot + 1).toLowerCase();
  return BY_EXTENSION[ext] ?? "fi_file";
}
