import { viewerFor, type ArtifactKind } from "./artifacts";

/**
 * Type-aware export formats for Feynest artifacts
 * (docs/architecture/artifact-craft.md, section 6).
 * Pure types & format mapping: no Node, no Electron.
 */

export type ArtifactExportFormat =
  | "docx"
  | "pptx"
  | "pdf"
  | "png"
  | "png-per-artboard"
  | "png-per-slide"
  | "svg"
  | "html-single"
  | "html-prototype"
  | "markdown"
  | "source"
  | "originals"
  | "zip"
  | "feynest-bundle";

export interface ArtifactExportOption {
  format: ArtifactExportFormat;
  label: string;
  hint?: string;
  /** File extension without leading dot, or "folder" when writing multiple files into a directory. */
  extension: string;
}

export interface ArtifactExportResult {
  canceled?: boolean;
  outputPath?: string;
  bytes?: number;
  fileCount?: number;
  format: ArtifactExportFormat;
}

export function exportOptionsFor(kind: ArtifactKind, entry: string): ArtifactExportOption[] {
  const viewer = viewerFor(entry);
  if (kind === "board" || viewer === "board") {
    return [
      { format: "png-per-artboard", label: "PNG per artboard", hint: "2x crisp PNGs", extension: "folder" },
      { format: "pdf", label: "PDF", hint: "One artboard per page", extension: "pdf" },
      { format: "html-prototype", label: "Clickable prototype", hint: "One HTML file following flows", extension: "html" },
      { format: "zip", label: "HTML & CSS ZIP", hint: "Artboards + tokens.css", extension: "zip" },
      { format: "feynest-bundle", label: "Feynest bundle", hint: ".feynest archive", extension: "feynest" },
    ];
  }
  if (kind === "slides" || viewer === "slides") {
    return [
      { format: "pptx", label: "PowerPoint", hint: ".pptx, editable text", extension: "pptx" },
      { format: "pdf", label: "PDF", hint: "One slide per page", extension: "pdf" },
      { format: "png-per-slide", label: "PNG per slide", hint: "1280x720 PNGs", extension: "folder" },
      { format: "html-single", label: "One-file HTML", hint: "Presents in any browser", extension: "html" },
    ];
  }
  if (kind === "doc" || kind === "report" || viewer === "markdown") {
    return [
      { format: "docx", label: "Word", hint: ".docx, headings and tables", extension: "docx" },
      { format: "pdf", label: "PDF", hint: "Vector print layout", extension: "pdf" },
      { format: "markdown", label: "Markdown", hint: ".md source", extension: "md" },
      { format: "html-single", label: "One-file HTML", hint: "Assets inlined", extension: "html" },
    ];
  }
  if (kind === "chart" || kind === "diagram" || viewer === "chart" || viewer === "mermaid") {
    return [
      { format: "svg", label: "SVG", hint: "Sharp vector at any size", extension: "svg" },
      { format: "png", label: "PNG (2x)", hint: "High-DPI raster", extension: "png" },
      { format: "pdf", label: "PDF", hint: "Vector print", extension: "pdf" },
      { format: "source", label: "Source file", hint: "JSON, Mermaid, or CSV", extension: "json" },
    ];
  }
  if (kind === "gallery" || kind === "video" || kind === "3d" || viewer === "gallery" || viewer === "video" || viewer === "model") {
    return [
      { format: "originals", label: "Original files", hint: "Copy untouched", extension: "folder" },
      { format: "zip", label: "ZIP archive", hint: "All files zipped", extension: "zip" },
      { format: "feynest-bundle", label: "Feynest bundle", hint: ".feynest archive", extension: "feynest" },
    ];
  }
  // Pages, apps, mixed
  return [
    { format: "html-single", label: "One-file HTML", hint: "Assets inlined, size checked", extension: "html" },
    { format: "pdf", label: "PDF", hint: "Vector print", extension: "pdf" },
    { format: "png", label: "PNG", hint: "Full-page capture", extension: "png" },
    { format: "feynest-bundle", label: "Feynest bundle", hint: ".feynest archive", extension: "feynest" },
  ];
}
