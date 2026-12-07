import React, { useState, useEffect, useRef } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ActionIcon } from "@/components/icons/actions";
import { LoaderCircle } from "@/components/animate-ui/icons/loader-circle";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { notify } from "@/lib/notify";
import { queryKeys } from "@/lib/queryKeys";
import { getFileIcon } from "@/lib/utils";

import Editor from "react-simple-code-editor";
import Prism from "prismjs";

// Import Prism languages - import in dependency order
// NOTE: We Don't import prism-core separately, it's included in prismjs
import "prismjs/components/prism-clike";
import "prismjs/components/prism-markup";
import "prismjs/components/prism-css";
import "prismjs/components/prism-javascript";
import "prismjs/components/prism-json";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-c";
import "prismjs/components/prism-cpp";
import "prismjs/components/prism-go";
import "prismjs/components/prism-java";
import "prismjs/components/prism-php";
import "prismjs/components/prism-python";
import "prismjs/components/prism-ruby";
import "prismjs/components/prism-rust";
import "prismjs/components/prism-sql";
import "prismjs/components/prism-yaml";
import "prismjs/components/prism-markdown";
// JSX/TSX must come after JavaScript (they extend it)
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-tsx";

interface CodeEditorProps {
  initialFileName?: string;
  initialContent?: string;
  currentPath?: string;
  onSave?: (fileName: string, content: string) => void;
  onClose?: () => void;
}

/**
 * Security: react-simple-code-editor (and the file preview) inject the
 * highlighter's return value with dangerouslySetInnerHTML. Anything that is not
 * Prism output must therefore be HTML-escaped first, otherwise opening a file
 * such as `<img src=x onerror=…>.txt` would execute script. Prism.highlight
 * escapes token text itself (Prism.util.encode).
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Our language names → loaded Prism grammar ids. */
const prismLanguageMap: Record<string, string> = {
  javascript: "javascript",
  jsx: "jsx",
  typescript: "typescript",
  tsx: "tsx",
  python: "python",
  java: "java",
  go: "go",
  php: "php",
  ruby: "ruby",
  html: "markup",
  xml: "markup",
  markup: "markup",
  css: "css",
  scss: "css",
  json: "json",
  yaml: "yaml",
  markdown: "markdown",
  bash: "bash",
  c: "c",
  cpp: "cpp",
  rust: "rust",
  sql: "sql",
};

/**
 * Safe-to-inject HTML for `code`. Only ever returns Prism output (when a
 * grammar is loaded) or fully escaped text — never the raw input.
 */
export function highlightToHtml(code: string, language: string): string {
  const prismLang = prismLanguageMap[language];
  const grammar = prismLang ? Prism.languages[prismLang] : undefined;
  if (!code || !grammar || typeof grammar !== "object") {
    return escapeHtml(code);
  }
  try {
    return Prism.highlight(code, grammar, prismLang);
  } catch {
    return escapeHtml(code);
  }
}

/** Language name for an extension (or a lower-cased bare file name like "dockerfile"). */
export function getLanguageFromExtension(ext: string): string {
  const languageMap: Record<string, string> = {
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    jsx: "jsx",
    ts: "typescript",
    tsx: "tsx",
    py: "python",
    java: "java",
    go: "go",
    php: "php",
    rb: "ruby",
    html: "html",
    htm: "html",
    xhtml: "html",
    css: "css",
    scss: "scss",
    sass: "scss",
    json: "json",
    xml: "xml",
    yml: "yaml",
    yaml: "yaml",
    md: "markdown",
    sh: "bash",
    bash: "bash",
    env: "bash",
    c: "c",
    cpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    h: "c",
    hpp: "cpp",
    rs: "rust",
    vue: "markup",
    swift: "swift",
    kt: "kotlin",
    kts: "kotlin",
    sql: "sql",
    dockerfile: "dockerfile",
    toml: "toml",
    ini: "ini",
    cfg: "ini",
    conf: "ini",
    graphql: "graphql",
    gql: "graphql",
    r: "r",
    lua: "lua",
    perl: "perl",
    pl: "perl",
    tf: "hcl",
    hcl: "hcl",
    zig: "zig",
    dart: "dart",
    scala: "scala",
    groovy: "groovy",
    ex: "elixir",
    exs: "elixir",
    erl: "erlang",
    clj: "clojure",
    nim: "nim",
  };

  return languageMap[ext] || "text";
}

const EDITOR_FONT =
  '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

export function CodeEditor({
  initialFileName = "",
  initialContent = "",
  currentPath = ".",
  onSave,
}: CodeEditorProps) {
  const [fileName, setFileName] = useState(initialFileName);
  const [content, setContent] = useState(initialContent);
  const [hasChanges, setHasChanges] = useState(false);

  useEffect(() => {
    setFileName(initialFileName);
    setContent(initialContent);
    setHasChanges(false);
  }, [initialFileName, initialContent]);

  const handleContentChange = (value: string) => {
    setContent(value);
    setHasChanges(true);
  };

  const handleFileNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFileName(e.target.value);
    setHasChanges(true);
  };

  const queryClient = useQueryClient();
  const saveMutation = useMutation({
    mutationFn: (vars: { fileName: string; content: string }) => {
      const filePath =
        currentPath === "." ? vars.fileName : `${currentPath}/${vars.fileName}`;
      return api("/write", {
        method: "POST",
        json: { filePath, content: vars.content },
      });
    },
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.files.all });
      notify.success(`Saved ${vars.fileName}`);
      setHasChanges(false);
      onSave?.(vars.fileName, vars.content);
    },
  });
  const isSaving = saveMutation.isPending;

  const runSave = (vars: { fileName: string; content: string }) => {
    saveMutation.mutate(vars, {
      onError: (error) => {
        notify.error(`Couldn't save ${vars.fileName}`, error, {
          retry: () => runSave(vars),
        });
      },
    });
  };

  const handleSave = () => {
    if (isSaving) return;
    if (!fileName.trim()) {
      notify.warning("Name the file before saving", {
        description: "Enter a file name in the box above the editor.",
      });
      return;
    }
    runSave({ fileName, content });
  };

  // Ctrl/Cmd+S: always call the latest handler. The old listener was bound
  // once on mount and saved the initial (stale) file name and content.
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const fileExt = fileName.split(".").pop()?.toLowerCase() || "";
  const language = getLanguageFromExtension(fileExt);
  const isCode = language !== "text";

  const highlightCode = (code: string): string =>
    highlightToHtml(code, language);

  const lineCount = content.split("\n").length;

  return (
    <div className="flex h-full flex-col bg-card">
      {/* Toolbar: name · language · unsaved · save */}
      <div className="flex items-center gap-2 border-b px-3 py-2 sm:px-4">
        <div className="grid size-8 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
          {getFileIcon(fileName || "untitled.txt", "size-4")}
        </div>
        <label htmlFor="editor-file-name" className="sr-only">
          File name
        </label>
        <Input
          id="editor-file-name"
          value={fileName}
          onChange={handleFileNameChange}
          placeholder="untitled.txt"
          spellCheck={false}
          autoComplete="off"
          className="h-8 min-w-0 max-w-xs flex-1 font-mono text-xs"
        />
        {isCode && (
          <Badge variant="outline" className="hidden shrink-0 sm:inline-flex">
            {language}
          </Badge>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span
            className="flex items-center gap-1.5 font-mono text-2xs text-muted-foreground"
            aria-live="polite"
          >
            {hasChanges && (
              <>
                <span
                  className="size-1.5 rounded-full bg-warning"
                  aria-hidden
                />
                <span className="hidden sm:inline">Unsaved</span>
                <span className="sr-only sm:hidden">Unsaved changes</span>
              </>
            )}
          </span>
          <AnimateIcon animateOnHover asChild>
            <Button
              onClick={handleSave}
              disabled={isSaving || !hasChanges}
              size="sm"
              title="Save (Ctrl+S)"
            >
              {isSaving ? (
                <LoaderCircle size={16} className="animate-spin" />
              ) : (
                <ActionIcon.confirm size={16} />
              )}
              {isSaving ? "Saving…" : "Save"}
            </Button>
          </AnimateIcon>
        </div>
      </div>

      {/* Editor: sunken Plex Mono well */}
      <div className="scrollbar-thin relative flex-1 overflow-auto bg-sunken">
        <div className="absolute inset-0">
          <Editor
            value={content}
            onValueChange={handleContentChange}
            highlight={highlightCode}
            placeholder="Start typing…"
            padding={16}
            spellCheck={false}
            style={{
              fontFamily: EDITOR_FONT,
              fontSize: 13,
              lineHeight: 1.65,
              minHeight: "100%",
              outline: "none",
              backgroundColor: "transparent",
              color: "hsl(var(--foreground))",
              fontVariantLigatures: "none",
            }}
            textareaClassName="editor-textarea"
            preClassName="editor-pre"
          />
        </div>
      </div>

      {/* Status bar */}
      <div className="flex h-8 items-center justify-between border-t px-3 font-mono text-2xs tabular-nums text-muted-foreground sm:px-4">
        <div className="flex items-center gap-4">
          <span>
            {lineCount.toLocaleString()} line{lineCount === 1 ? "" : "s"}
          </span>
          <span>{content.length.toLocaleString()} chars</span>
          <span className="hidden sm:inline">
            {isCode ? language : "plain text"}
          </span>
        </div>
        <div className="hidden items-center gap-1.5 sm:flex">
          <kbd className="rounded-sm border border-border-strong bg-card px-1.5 py-px text-2xs text-foreground">
            Ctrl S
          </kbd>
          <span>to save</span>
        </div>
      </div>
    </div>
  );
}
