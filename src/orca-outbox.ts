import { useCallback, useRef, useState } from "react";
import type {
  OrcaDraft,
  OrcaRoomMessage,
  OrcaRoomSnapshot,
} from "./orca-chat-model.ts";

export type OrcaSend = OrcaDraft & {
  id: string;
  phase: "sending" | "accepted" | "uncertain" | "rejected";
  error?: string;
};

export function unconfirmedOrcaSends(
  sends: OrcaSend[],
  room?: OrcaRoomSnapshot,
) {
  if (!room) return sends;
  const confirmed = new Set(
    room.messages
      .filter((row) => row.role === "user")
      .flatMap((row) => [row.id, row.operationId]),
  );
  const queued = new Set(room.queued?.map((row) => row.id));
  const remaining = sends.filter(
    (send) =>
      !confirmed.has(send.id) &&
      !(
        send.requestId &&
        (confirmed.has(send.requestId) || queued.has(send.requestId))
      ),
  );
  return remaining.length === sends.length ? sends : remaining;
}

function restore(key: string): OrcaSend[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "[]");
    if (Array.isArray(value))
      return value
        .filter(
          (row) =>
            row &&
            typeof row.id === "string" &&
            typeof row.text === "string" &&
            (typeof row.requestId === "string" ||
              typeof row.messageId === "string") &&
            ["sending", "accepted", "uncertain", "rejected"].includes(
              row.phase,
            ),
        )
        .slice(-32)
        .map((row) =>
          row.phase === "sending" ? { ...row, phase: "uncertain" } : row,
        );
  } catch {}
  return [];
}

export function useOrcaOutbox(key: string) {
  const [entries, setEntries] = useState(() => restore(key));
  const entriesRef = useRef(entries);
  const change = useCallback(
    (apply: (old: OrcaSend[]) => OrcaSend[]) => {
      const current = entriesRef.current;
      const next = apply(current);
      if (next === current) return;
      entriesRef.current = next;
      setEntries(next);
      try {
        if (next.length) sessionStorage.setItem(key, JSON.stringify(next));
        else sessionStorage.removeItem(key);
      } catch {}
    },
    [key],
  );
  return { entries, change };
}

export function withOrcaSends(messages: OrcaRoomMessage[], sends: OrcaSend[]) {
  const visible: (OrcaRoomMessage & { local?: OrcaSend })[] = [...messages];
  const known = new Set(messages.flatMap((row) => [row.id, row.operationId]));
  for (const send of sends.filter(
    (row) => !known.has(row.id) && !known.has(row.requestId ?? row.messageId),
  )) {
    // A direct or Bot send already records the original time in its request ID.
    const sentAt = /^(\d{13})-[a-f0-9]{32}$/.exec(send.requestId ?? "")?.[1];
    visible.push({
      id: send.id,
      role: "user",
      author: "",
      text: send.text,
      ...(sentAt && { createdAt: new Date(Number(sentAt)).toISOString() }),
      files: send.files ?? [],
      local: send,
    });
  }
  return visible;
}
