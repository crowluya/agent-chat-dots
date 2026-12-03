import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { safeHTMLPreview } from "./attachment-model";
import type { PreviewReading } from "./use-preview-reading";

export function HTMLReadingPreview({
  content,
  title,
  reading,
  onReady,
}: {
  content: string;
  title: string;
  reading: PreviewReading;
  onReady: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);
  const document = useMemo(() => safeHTMLPreview(content), [content]);
  useLayoutEffect(() => {
    if (!loaded) return;
    const win = frame.current?.contentWindow,
      doc = frame.current?.contentDocument;
    if (!win || !doc) return;
    const target = reading.position("preview");
    let restoring = true,
      animation = 0;
    const started = performance.now();
    const restore = () => {
      if (!restoring) return;
      if (frame.current?.contentDocument !== doc) {
        restoring = false;
        return;
      }
      const el = doc.scrollingElement;
      if (!el) return;
      win.scrollTo({ left: target.x, top: target.y, behavior: "instant" });
      if (
        (el.scrollWidth - win.innerWidth >= target.x &&
          el.scrollHeight - win.innerHeight >= target.y) ||
        performance.now() - started > 3000
      )
        restoring = false;
      else animation = requestAnimationFrame(restore);
    };
    restore();
    const save = () => {
      if (
        !restoring &&
        frame.current?.isConnected &&
        frame.current.contentDocument === doc
      )
        reading.save("preview", { x: win.scrollX, y: win.scrollY });
    };
    const interact = () => {
      restoring = false;
      cancelAnimationFrame(animation);
    };
    const events = ["wheel", "pointerdown", "touchstart", "keydown"] as const;
    doc.addEventListener("scroll", save, { passive: true });
    for (const event of events)
      doc.addEventListener(event, interact, { passive: true, capture: true });
    return () => {
      cancelAnimationFrame(animation);
      doc.removeEventListener("scroll", save);
      for (const event of events)
        doc.removeEventListener(event, interact, true);
      save();
      reading.flush();
    };
  }, [loaded, reading]);
  // Only same-origin access is allowed for the parent to observe scroll. Never
  // add allow-scripts: uploaded code stays blocked by BOTH sandbox and CSP.
  return (
    <iframe
      ref={frame}
      className="html-attachment-preview"
      title={title}
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={document}
      onLoad={() => {
        setLoaded((n) => n + 1);
        onReady();
      }}
    />
  );
}
