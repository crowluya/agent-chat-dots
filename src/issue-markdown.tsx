import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Root, RootContent } from "hast";
import type { ReactNode } from "react";
import type { Attachment as IssueAttachment } from "../contracts/management/index";
import type { Attachment } from "./api";
import { AttachmentCard, previewKind } from "./attachment-preview";

const attachmentReference =
  /^(?:attachment:\/\/|(?:https?:\/\/[^/?#]+)?\/api\/attachments\/)([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\/(?:download|content))?(?:[?#].*)?$/i;

function referenceID(url: unknown) {
  return typeof url === "string"
    ? attachmentReference.exec(url)?.[1].toLowerCase()
    : undefined;
}

export function previewAttachment(file: IssueAttachment): Attachment {
  return {
    id: file.id,
    filename: file.filename,
    content_type: file.contentType,
    size_bytes: file.sizeBytes,
  };
}

export function IssueMarkdown({
  text,
  attachments,
  ctx,
  onOpen,
  separateAttachments = false,
}: {
  text: string;
  attachments?: IssueAttachment[];
  ctx: { workspace: { id: string }; notify: (message: string) => void };
  onOpen: (id: string) => void;
  separateAttachments?: boolean;
}) {
  const files = new Map(attachments?.map((file) => [file.id, file]));
  const linkedFile = (url: unknown) => files.get(referenceID(url) || "");
  // Traverse actual links and images so fenced code and reference definitions
  // cannot accidentally hide an attached file from the list.
  function addUnlinkedFiles() {
    return (root: Root) => {
      const shown = new Set<string>();
      function visit(node: Root | RootContent): boolean {
        let containsAttachment = false;
        if ("children" in node)
          for (const child of node.children)
            containsAttachment = visit(child) || containsAttachment;
        if (node.type !== "element") return containsAttachment;
        if (node.tagName === "a" && containsAttachment) {
          // An image used as link text already opens its own preview.
          node.tagName = "span";
          node.properties = {};
          return true;
        }
        const file =
          node.tagName === "img"
            ? linkedFile(node.properties.src)
            : node.tagName === "a"
              ? linkedFile(node.properties.href)
              : undefined;
        if (file) shown.add(file.id);
        return containsAttachment || !!file;
      }
      visit(root);
      if (separateAttachments) return;
      for (const file of files.values()) {
        if (shown.has(file.id)) continue;
        root.children.push({
          type: "element",
          tagName: "a",
          properties: {
            href: `attachment://${file.id}`,
            dataIssueAttachmentCard: true,
          },
          children: [],
        });
      }
    };
  }
  const card = (file: IssueAttachment, inline = false) => (
    <AttachmentCard
      file={previewAttachment(file)}
      ctx={ctx}
      inline={inline}
      onOpen={() => onOpen(file.id)}
    />
  );
  const link = (file: IssueAttachment, label: ReactNode) => (
    <button
      type="button"
      className="blue-text issue-attachment-link"
      onClick={() => onOpen(file.id)}
    >
      {label || file.filename}
    </button>
  );
  return (
    <div className="rich-message issue-attachment-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={files.size ? [addUnlinkedFiles] : []}
        urlTransform={(url) => {
          const id = referenceID(url);
          return id && attachments
            ? files.has(id)
              ? `attachment://${id}`
              : ""
            : defaultUrlTransform(url);
        }}
        components={{
          img: ({ node: _node, src, alt, ...props }) => {
            const file = linkedFile(src);
            if (file)
              return !separateAttachments &&
                previewKind(previewAttachment(file)) === "image"
                ? card(file, true)
                : link(file, alt);
            return src ? (
              <img {...props} src={src} alt={alt} loading="lazy" />
            ) : (
              <span>{alt}</span>
            );
          },
          a: ({ node, href, children, ...props }) => {
            const file = linkedFile(href);
            if (!file)
              return href ? (
                <a {...props} href={href}>
                  {children}
                </a>
              ) : (
                <span>{children}</span>
              );
            if (node?.properties.dataIssueAttachmentCard) return card(file);
            return link(file, children);
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
