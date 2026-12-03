export class ManagementError extends Error {
  constructor(code, message, status = 400, outcome = "not_submitted") {
    super(message);
    Object.assign(this, { code, status, outcome });
  }
}
export const reject = (message, code = "INVALID_INPUT", status = 400) => {
  throw new ManagementError(code, message, status);
};
export function fields(value, allowed) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    reject("请求包含不支持的字段");
}
export function opaque(value, label = "ID") {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 512 ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    reject(`${label} 无效`);
  return value;
}
