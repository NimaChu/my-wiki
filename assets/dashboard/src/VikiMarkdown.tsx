import { Children, isValidElement, useMemo, useState, type ReactNode } from "react";
import { Check, Code2, Copy, Download, Ellipsis, ImageDown, LoaderCircle } from "lucide-react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { stripDanglingSourceFootnotes } from "./answer-markdown.js";
import "katex/dist/katex.min.css";

export default function VikiMarkdown({ content, pending = false, language = "en" }: { content: string; pending?: boolean; language?: "en" | "zh" }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      components={{
        a: ({ href, children }) => pending ? <span>{children}</span> : <a href={href} target="_blank" rel="noreferrer">{children}</a>,
        table: ({ children }) => <div className="viki-table-scroll"><table>{children}</table></div>,
        pre: ({ children }) => {
          const childItems = Children.toArray(children);
          const child = childItems.length === 1 ? childItems[0] : null;
          const source = isValidElement<{ className?: string; children?: ReactNode }>(child)
            ? textContent(child.props.children).replace(/\n$/, "") : "";
          if (!pending && isValidElement<{ className?: string; children?: ReactNode }>(child)
            && /(?:^|\s)language-(?:svg|xml)(?:\s|$)/.test(child.props.className || "")
            && /^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(source)) {
            return <SafeSvgPreview source={source} language={language} />;
          }
          return <pre>{children}</pre>;
        },
        img: () => null
      }}
    >
      {pending ? stripDanglingSourceFootnotes(content) : content}
    </ReactMarkdown>
  );
}

function SafeSvgPreview({ source, language }: { source: string; language: "en" | "zh" }) {
  const svg = useMemo(() => sanitizeSvg(source), [source]);
  const [codeVisible, setCodeVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const [savingPng, setSavingPng] = useState(false);
  if (!svg) return <pre><code className="language-svg">{source}</code></pre>;
  const ratio = svgAspectRatio(svg);
  const htmlDocument = svgHtmlDocument(svg);
  const labels = language === "zh" ? {
    preview: "SVG 图表预览", actions: "SVG 操作", download: "下载 HTML", png: "保存为 PNG",
    copy: "复制代码", copied: "已复制", show: "查看代码", hide: "收起代码", code: "SVG 代码"
  } : {
    preview: "SVG diagram preview", actions: "SVG actions", download: "Download HTML", png: "Save as PNG",
    copy: "Copy code", copied: "Copied", show: "View code", hide: "Hide code", code: "SVG code"
  };
  const closeMenu = (target: HTMLElement) => {
    const menu = target.closest("details");
    if (menu) menu.open = false;
  };
  const copyCode = async (target: HTMLElement) => {
    await navigator.clipboard.writeText(svg);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
    closeMenu(target);
  };
  const savePng = async (target: HTMLElement) => {
    closeMenu(target);
    setSavingPng(true);
    try {
      await downloadSvgPng(svg, svgFilename("png"));
    } finally {
      setSavingPng(false);
    }
  };
  return <figure className="viki-svg-preview">
    <div className="viki-svg-frame">
      <iframe title={labels.preview} sandbox="" srcDoc={htmlDocument} style={{ aspectRatio: ratio }} />
      <details className="viki-svg-actions" onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}>
        <summary aria-label={labels.actions} title={labels.actions}><Ellipsis size={18} aria-hidden="true" /></summary>
        <div role="menu" aria-label={labels.actions}>
          <button type="button" role="menuitem" onClick={(event) => {
            downloadBlob(new Blob([htmlDocument], { type: "text/html;charset=utf-8" }), svgFilename("html"));
            closeMenu(event.currentTarget);
          }}><Download size={16} aria-hidden="true" />{labels.download}</button>
          <button type="button" role="menuitem" disabled={savingPng} onClick={(event) => void savePng(event.currentTarget)}>
            {savingPng ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <ImageDown size={16} aria-hidden="true" />}{labels.png}
          </button>
          <button type="button" role="menuitem" onClick={(event) => void copyCode(event.currentTarget)}>
            {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copied ? labels.copied : labels.copy}
          </button>
          <button type="button" role="menuitem" onClick={(event) => {
            setCodeVisible((visible) => !visible);
            closeMenu(event.currentTarget);
          }}><Code2 size={16} aria-hidden="true" />{codeVisible ? labels.hide : labels.show}</button>
        </div>
      </details>
    </div>
    {codeVisible ? <div className="viki-svg-source"><strong>{labels.code}</strong><pre><code className="language-svg">{svg}</code></pre></div> : null}
  </figure>;
}

function svgHtmlDocument(svg: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'"><title>Viki SVG</title><style>html,body{width:100%;height:100%;margin:0;overflow:hidden;background:transparent}body{display:grid;place-items:center}svg{display:block;max-width:100%;max-height:100%;width:100%;height:auto}</style></head><body>${svg}</body></html>`;
}

function svgFilename(extension: "html" | "png") {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `viki-svg-${stamp}.${extension}`;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function downloadSvgPng(svg: string, filename: string) {
  const dimensions = svgCanvasSize(svg);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.drawImage(image, 0, 0, dimensions.width, dimensions.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("PNG export failed")), "image/png"));
    downloadBlob(blob, filename);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function svgCanvasSize(svg: string) {
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const viewBox = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number) || [];
  const viewWidth = viewBox.length === 4 && viewBox[2] > 0 ? viewBox[2] : 0;
  const viewHeight = viewBox.length === 4 && viewBox[3] > 0 ? viewBox[3] : 0;
  const width = numericSvgLength(root.getAttribute("width")) || viewWidth || 1200;
  const height = numericSvgLength(root.getAttribute("height")) || viewHeight || width / (Number(svgAspectRatio(svg)) || 16 / 9);
  const scale = Math.min(1, 2400 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function numericSvgLength(value: string | null) {
  const match = value?.trim().match(/^([+\-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i);
  const number = Number(match?.[1]);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function sanitizeSvg(source: string) {
  if (source.length > 2 * 1024 * 1024 || typeof DOMParser === "undefined") return "";
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  if (parsed.querySelector("parsererror") || parsed.documentElement.localName.toLowerCase() !== "svg") return "";
  const root = parsed.documentElement;
  for (const element of [...root.querySelectorAll("script,foreignObject,iframe,object,embed,link,meta,base,form,input,button,textarea,select")]) element.remove();
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (element.localName.toLowerCase() === "style" && unsafeCss(element.textContent || "")) {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith("on") || /javascript\s*:/i.test(value) || (name === "style" && unsafeCss(value))) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (["href", "xlink:href", "src"].includes(name)
        && !value.startsWith("#")
        && !/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(value)) element.removeAttribute(attribute.name);
    }
  }
  return new XMLSerializer().serializeToString(root);
}

function unsafeCss(value: string) {
  return /@import|expression\s*\(|javascript\s*:|url\s*\(\s*(?!["']?#)/i.test(value);
}

function svgAspectRatio(svg: string) {
  const viewBox = svg.match(/\bviewBox=["']\s*[-+\d.e]+\s+[-+\d.e]+\s+([-+\d.e]+)\s+([-+\d.e]+)\s*["']/i);
  const width = Number(viewBox?.[1]);
  const height = Number(viewBox?.[2]);
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9;
  return String(Math.max(0.5, Math.min(3, ratio)));
}

function textContent(value: ReactNode): string {
  return Children.toArray(value).map((item) => typeof item === "string" || typeof item === "number" ? String(item) : "").join("");
}
