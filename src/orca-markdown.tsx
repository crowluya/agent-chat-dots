import {
  isValidElement,
  memo,
  useDeferredValue,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { t } from "./i18n";

for (const [name, language] of Object.entries({
  bash,
  css,
  diff,
  go,
  java,
  javascript,
  json,
  markdown,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
}))
  hljs.registerLanguage(name, language);
hljs.registerAliases(["sh", "shell", "zsh"], { languageName: "bash" });
hljs.registerAliases(["html", "svg"], { languageName: "xml" });
hljs.registerAliases(["jsx"], { languageName: "javascript" });
hljs.registerAliases(["tsx"], { languageName: "typescript" });

function codeText(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value)) return value.map(codeText).join("");
  if (isValidElement<{ children?: ReactNode }>(value))
    return codeText(value.props.children);
  return "";
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const tag = isValidElement<{ className?: string }>(children)
    ? /(?:^|\s)language-([^\s]+)/.exec(children.props.className || "")?.[1]
    : undefined;
  const code = codeText(children).replace(/\n$/, "");
  const deferred = useDeferredValue(code);
  const [wrapped, setWrapped] = useState(false);
  const [copy, setCopy] = useState<"copied" | "failed">();
  const html = useMemo(() => {
    if (!tag || !hljs.getLanguage(tag) || deferred.length > 24000) return;
    try {
      return hljs.highlight(deferred, { language: tag, ignoreIllegals: true })
        .value;
    } catch {
      return undefined;
    }
  }, [tag, deferred]);
  const display =
    html && code.startsWith(deferred) ? (
      <>
        <span dangerouslySetInnerHTML={{ __html: html }} />
        {code.slice(deferred.length)}
      </>
    ) : (
      code
    );
  return (
    <section className="orca-code">
      <div className="orca-code-toolbar">
        <span>{tag || t("代码")}</span>
        <button
          type="button"
          className="text-button"
          aria-pressed={wrapped}
          onClick={() => setWrapped((value) => !value)}
        >
          {t("自动换行")}
        </button>
        <button
          type="button"
          className="text-button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setCopy("copied");
            } catch {
              setCopy("failed");
            }
          }}
        >
          {t(copy === "copied" ? "已复制" : "复制代码")}
        </button>
      </div>
      {copy === "failed" && (
        <span role="status">{t("复制失败，请手动选择代码。")}</span>
      )}
      <pre className={wrapped ? "orca-code-wrapped" : undefined}>
        <code className="hljs">{display}</code>
      </pre>
    </section>
  );
}

const components: Components = {
  p: ({ children }) => <p className="markdown-paragraph">{children}</p>,
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ children, href }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => (
    <div className="orca-markdown-table">
      <table>{children}</table>
    </div>
  ),
};
const plugins = [remarkGfm];

export const OrcaMarkdown = memo(function OrcaMarkdown({
  text,
}: {
  text: string;
}) {
  return (
    <div className="rich-message orca-markdown">
      <ReactMarkdown skipHtml remarkPlugins={plugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
