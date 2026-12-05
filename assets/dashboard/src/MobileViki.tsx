import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Viki } from "./Viki";
import { WorkspaceActions } from "./WorkspaceActions";

const DocumentPreview = lazy(() => import("./DocumentPreview"));
const QueueSummary = lazy(() => import("./QueueSummary").then((module) => ({ default: module.QueueSummary })));
const mobileChatQuery = "(max-width: 760px), (hover: none) and (pointer: coarse)";

export function useMobileChat() {
  const [mobile, setMobile] = useState(() => window.matchMedia(mobileChatQuery).matches);
  useEffect(() => {
    const media = window.matchMedia(mobileChatQuery);
    const update = () => setMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return mobile;
}

export function MobileViki({ language }: { language: "zh" | "en" }) {
  const [documentPath, setDocumentPath] = useState<string | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!queueOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = document.querySelector<HTMLElement>(".mobile-maintenance-queue");
    panel?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.body.classList.contains("has-document-preview")) setQueueOpen(false);
    };
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("keydown", escape); previous?.focus(); };
  }, [queueOpen]);
  useEffect(() => {
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
    document.body.classList.add("has-mobile-chat");
    const viewport = window.visualViewport;
    // Mobile keyboards resize the visual viewport, not always the layout viewport.
    const update = () => {
      if (!root.current || !viewport || viewport.scale !== 1) return;
      root.current.style.setProperty("--chat-height", `${viewport.height}px`);
      root.current.style.setProperty("--chat-top", `${viewport.offsetTop}px`);
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      document.body.classList.remove("has-mobile-chat");
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [language]);
  return <main className="mobile-chat-root" ref={root}>
    <div inert={queueOpen}>
      <Viki language={language} standalone onOpenDocument={setDocumentPath}
        headerActions={<WorkspaceActions language={language} onOpenQueue={() => setQueueOpen(true)} />} />
    </div>
    {queueOpen ? createPortal(<section className="mobile-maintenance-queue" role="dialog" aria-modal="true" aria-label={language === "zh" ? "维护队列" : "Maintenance queue"} tabIndex={-1}>
      <Suspense fallback={<p role="status">{language === "zh" ? "正在读取维护队列…" : "Loading maintenance queue…"}</p>}>
        <QueueSummary language={language} onSelect={(id) => setDocumentPath(`${id}.md`)} onClose={() => setQueueOpen(false)} />
      </Suspense>
    </section>, document.body) : null}
    {documentPath ? <Suspense fallback={null}>
      <DocumentPreview source={{ kind: "note", path: documentPath }} zh={language === "zh"} onClose={() => setDocumentPath(null)} />
    </Suspense> : null}
  </main>;
}
