import { fields, reject } from "../../management-service/errors.mjs";
// A deliberately bounded Paperclip configuration, not a Multica runtime form.
// Existing arbitrary adapter/runtime configurations are never copied or replaced.
export class PaperclipAgentConfiguration {
  async form() {
    return {
      id: "paperclip-process-v1",
      fields: [
        {
          key: "command",
          label: "进程命令",
          type: "text",
          required: true,
          defaultValue: "",
        },
        {
          key: "arguments",
          label: "进程参数 JSON 数组",
          type: "text",
          required: true,
          defaultValue: "[]",
        },
      ],
    };
  }
  validate(input) {
    fields(input, ["formId", "values"]);
    if (input.formId !== "paperclip-process-v1")
      reject("Paperclip 配置表单不匹配");
    fields(input.values, ["command", "arguments"]);
    const { command, arguments: raw } = input.values;
    if (
      typeof command !== "string" ||
      !command.trim() ||
      command.length > 2000 ||
      typeof raw !== "string" ||
      raw.length > 10000
    )
      reject("Paperclip 进程配置无效");
    let args;
    try {
      args = JSON.parse(raw);
    } catch {
      reject("进程参数必须是 JSON 字符串数组");
    }
    if (
      !Array.isArray(args) ||
      args.length > 32 ||
      args.some((a) => typeof a !== "string" || a.length > 2000)
    )
      reject("进程参数必须是 JSON 字符串数组");
    return { command, args };
  }
}
