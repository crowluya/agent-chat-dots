// Native routers/proxies may send text or HTML for errors, notably a missing
// optional route. Keep the HTTP verdict without returning untrusted bodies.
export function invalidNativeJSON(status) {
  const errorStatus = status >= 400 && status <= 599 ? status : 502;
  return Object.assign(
    Error(
      errorStatus === status
        ? `Multica 请求失败（HTTP ${status}）。`
        : "Multica 响应格式异常，请稍后重试。",
    ),
    { status: errorStatus },
  );
}
