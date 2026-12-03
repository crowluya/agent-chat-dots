import { fields, opaque, reject } from "../../management-service/errors.mjs";

// Multica configuration is a separate contract from application Agent profiles.
export class MulticaAgentConfiguration {
  constructor(provider) {
    this.provider = provider;
  }
  async form(ctx) {
    const runtimes = await this.provider.read(ctx, "/api/runtimes");
    if (!Array.isArray(runtimes)) this.provider.invalid();
    return {
      id: "multica-agent-v1",
      fields: [
        {
          key: "runtimeId",
          label: "运行时",
          type: "select",
          required: true,
          defaultValue: "",
          options: runtimes.map((r) => ({
            value: r.id,
            label: r.name || r.id,
          })),
        },
        { key: "model", label: "模型", type: "text", defaultValue: "" },
        {
          key: "maxConcurrentTasks",
          label: "最大并发任务",
          type: "number",
          required: true,
          min: 1,
          max: 50,
          defaultValue: 6,
        },
        {
          key: "permission",
          label: "调用范围",
          type: "select",
          defaultValue: "private",
          options: [
            { value: "private", label: "仅我可调用" },
            { value: "public_to", label: "工作区成员可调用" },
          ],
        },
      ],
    };
  }
  async validate(ctx, input, current) {
    fields(input, ["formId", "values"]);
    if (input.formId !== "multica-agent-v1") reject("提供方配置表单无效");
    fields(input.values, [
      "runtimeId",
      "model",
      "maxConcurrentTasks",
      "permission",
    ]);
    const { runtimeId, model, maxConcurrentTasks, permission } = input.values;
    opaque(runtimeId, "运行时");
    if (
      typeof model !== "string" ||
      model.length > 500 ||
      !Number.isInteger(maxConcurrentTasks) ||
      maxConcurrentTasks < 1 ||
      maxConcurrentTasks > 50 ||
      !["private", "public_to"].includes(permission)
    )
      reject("智能体运行配置无效");
    const form = await this.form(ctx);
    if (!form.fields[0].options.some((r) => r.value === runtimeId))
      reject("运行时不可访问", "FORBIDDEN", 403);
    const data = {
      runtime_id: runtimeId,
      model,
      max_concurrent_tasks: maxConcurrentTasks,
    };
    if (current && current.owner_id !== ctx.principalId) {
      if (permission !== current.permission_mode)
        reject("只有拥有者可以修改调用范围", "FORBIDDEN", 403);
    } else {
      data.permission_mode = permission;
      data.invocation_targets =
        permission === "public_to"
          ? [{ target_type: "workspace", target_id: ctx.scopeId }]
          : [];
    }
    return data;
  }
  async get(ctx, id) {
    const row = await this.provider.read(
      ctx,
      `/api/agents/${encodeURIComponent(id)}`,
    );
    if (row?.id !== id) this.provider.invalid();
    this.provider.agent(ctx, row);
    return {
      formId: "multica-agent-v1",
      values: {
        runtimeId: row.runtime_id || "",
        model: row.model || "",
        maxConcurrentTasks: row.max_concurrent_tasks || 6,
        permission: row.permission_mode || "private",
      },
    };
  }
  async update(ctx, id, input) {
    const current = await this.provider.read(
      ctx,
      `/api/agents/${encodeURIComponent(id)}`,
    );
    if (current?.id !== id) this.provider.invalid();
    this.provider.agent(ctx, current);
    const data = await this.validate(ctx, input, current);
    return this.provider.write(
      ctx,
      `/api/agents/${encodeURIComponent(id)}`,
      "PUT",
      data,
      (row) => {
        if (row?.id !== id) this.provider.invalid("unknown");
        return this.provider.agent(ctx, row, "unknown");
      },
      "management_only",
    );
  }
}
