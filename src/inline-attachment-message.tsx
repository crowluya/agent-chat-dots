import type { ReactNode } from "react";
import type { Attachment } from "./api";
import { imageParts } from "./inline-attachments";
export function InlineAttachmentMessage({
  text,
  files = [],
  renderText,
  renderAttachment,
}: {
  text: string;
  files?: Attachment[];
  renderText: (text: string) => ReactNode;
  renderAttachment: (file: Attachment) => ReactNode;
}) {
  return (
    <div className="inline-attachment-message">
      {imageParts(text, files).map((part, i) => (
        <div key={i}>
          {"file" in part ? renderAttachment(part.file) : renderText(part.text)}
        </div>
      ))}
    </div>
  );
}
