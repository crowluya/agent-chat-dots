import { useLayoutEffect, useRef } from "react";
import {
  stepChatInputHistory,
  type ChatInputHistory,
} from "./chat-input-history";

export function useChatInputHistory(source: ChatInputHistory | undefined) {
  const browsing = useRef<Parameters<typeof stepChatInputHistory>[0]>(null);
  useLayoutEffect(() => {
    browsing.current = null;
  }, [source?.scope]);

  return {
    reset() {
      browsing.current = null;
    },
    move(
      event: Pick<
        KeyboardEvent,
        "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "preventDefault"
      >,
      value: string,
    ) {
      if (
        !source ||
        (event.key !== "ArrowUp" && event.key !== "ArrowDown") ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const result = stepChatInputHistory(
        browsing.current,
        source,
        event.key,
        value,
      );
      if (!result) return;
      browsing.current = result.next;
      event.preventDefault();
      return result.text;
    },
  };
}
