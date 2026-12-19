import { useRef, useState, type FormEvent } from "react";
import { api, errorText, jsonBody } from "./api";
import { t } from "./i18n";
import type { OrcaTarget } from "./orca-chat-model";
import { Button } from "./ui";
import { useChatCompletion } from "./use-chat-completion";

const templates = [
  {
    id: "review",
    name: "代码审查",
    purpose: "审查代码变更，指出会影响正确性、可靠性或维护的具体问题。",
    instructions:
      "先看变更和现有测试。按影响排序，标注文件和行号，并给出验证方式。",
  },
  {
    id: "project",
    name: "项目助理",
    purpose: "梳理项目进度、待办事项和阻塞问题。",
    instructions:
      "先确认目标、负责人和截止时间。把已完成、待推进事项和需要确认的问题写清楚。",
  },
  {
    id: "research",
    name: "资料整理",
    purpose: "整理给定资料，提炼结论并保留来源。",
    instructions:
      "按主题组织内容，为关键结论注明出处，并指出资料中仍未确认的问题。",
  },
];

export function OrcaBotCreate({
  workspace,
  agents,
  onCreated,
  onManage,
  onCancel,
}: {
  workspace: string;
  agents: string[];
  onCancel: () => void;
} & (
  | { onCreated: (target: OrcaTarget) => void; onManage?: never }
  | { onManage: (key: string) => void; onCreated?: never }
)) {
  const [draftId] = useState(() => crypto.randomUUID());
  const [template, setTemplate] = useState("");
  const [name, setName] = useState("");
  const [agent, setAgent] = useState(
    agents.includes("codex") ? "codex" : (agents[0] ?? ""),
  );
  const [purpose, setPurpose] = useState("");
  const [instructions, setInstructions] = useState("");
  const [asking, setAsking] = useState(false);
  const [suggestionRequest, setSuggestionRequest] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef({ key: "", id: "" });
  const saving = useRef(false);
  const completion = useChatCompletion(
    {
      scope: draftId + ":" + suggestionRequest,
      kind: "orca-bot-setup",
      id: draftId,
      history: purpose.trim() ? [{ role: "user", content: purpose }] : [],
    },
    workspace,
    instructions,
    asking && !busy,
  );
  const suggestedText = instructions + completion.suffix;
  const canAccept = Boolean(completion.suffix && suggestedText.length <= 500);
  const waitingForSuggestion =
    asking &&
    !completion.suffix &&
    completion.status !== "unavailable" &&
    completion.status !== "empty";
  const canCreate = Boolean(
    name.trim() && purpose.trim() && agents.includes(agent),
  );

  function acceptSuggestion() {
    if (!canAccept) return;
    setInstructions(suggestedText);
    setAsking(false);
    completion.dismiss();
  }

  function useTemplate(selected: string) {
    const previous = templates.find((item) => item.id === template);
    const next = templates.find((item) => item.id === selected);
    setTemplate(selected);
    if (!name || (previous && name === t(previous.name)))
      setName(next ? t(next.name) : "");
    if (!purpose || (previous && purpose === t(previous.purpose)))
      setPurpose(next ? t(next.purpose) : "");
    if (
      !instructions ||
      (previous && instructions === t(previous.instructions))
    )
      setInstructions(next ? t(next.instructions) : "");
    setAsking(false);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!canCreate || saving.current) return;
    const input = {
      name: name.trim(),
      agent,
      purpose: purpose.trim(),
      instructions: instructions.trim(),
    };
    const key = JSON.stringify(input);
    if (attempt.current.key !== key)
      attempt.current = { key, id: crypto.randomUUID() };
    saving.current = true;
    setBusy(true);
    setAsking(false);
    setError("");
    try {
      const body = jsonBody({ ...input, requestId: attempt.current.id });
      if (onManage) {
        const result = await api<{ key: string }>(
          "/app/orca/bots",
          workspace,
          body,
        );
        onManage(result.key);
      } else {
        onCreated(
          await api<OrcaTarget>("/app/orca/bot-create", workspace, body),
        );
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="orca-new orca-bot-create page-pad">
      <h2>{t("创建 Bot")}</h2>
      <form onSubmit={create}>
        <label>
          {t("角色模板")}
          <select
            value={template}
            disabled={busy}
            onChange={(event) => useTemplate(event.target.value)}
          >
            <option value="">{t("从空白开始")}</option>
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {t(item.name)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("Bot 名称")}
          <input
            required
            maxLength={64}
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t("智能体")}
          <select
            value={agent}
            disabled={busy}
            onChange={(event) => setAgent(event.target.value)}
          >
            {agents.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        <label>
          {t("角色目标")}
          <textarea
            required
            rows={2}
            maxLength={1000}
            value={purpose}
            disabled={busy}
            onChange={(event) => {
              setPurpose(event.target.value);
              setAsking(false);
            }}
          />
        </label>
        <div className="orca-bot-instructions">
          <label>
            {t("自定义设定")}
            <textarea
              rows={4}
              maxLength={500}
              value={instructions}
              disabled={busy}
              onChange={(event) => {
                setInstructions(event.target.value);
                setAsking(false);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Tab" &&
                  !event.shiftKey &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.altKey &&
                  !event.nativeEvent.isComposing &&
                  canAccept
                ) {
                  event.preventDefault();
                  acceptSuggestion();
                }
              }}
            />
          </label>
          <div className="orca-bot-suggestion-actions">
            <Button
              icon="zap"
              disabled={
                busy ||
                (!purpose.trim() && !instructions.trim()) ||
                instructions.length >= 500 ||
                waitingForSuggestion
              }
              onClick={() => {
                setSuggestionRequest((current) => current + 1);
                setAsking(true);
              }}
            >
              {t("AI 补全")}
            </Button>
            {canAccept && (
              <Button onClick={acceptSuggestion}>{t("采用建议")}</Button>
            )}
            {asking && !canAccept && (
              <span role="status">
                {completion.status === "unavailable"
                  ? t("补全暂不可用，可继续输入")
                  : completion.status === "empty"
                    ? t("没有合适的补全建议")
                    : completion.suffix
                      ? t("建议超过剩余字数")
                      : t("正在预测…")}
              </span>
            )}
          </div>
          {canAccept && (
            <p className="orca-bot-suggestion">{completion.suffix}</p>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="header-actions">
          <Button onClick={onCancel} disabled={busy}>
            {t("取消")}
          </Button>
          <Button type="submit" primary disabled={!canCreate || busy}>
            {t(busy ? "正在创建…" : "创建 Bot")}
          </Button>
        </div>
      </form>
    </section>
  );
}
