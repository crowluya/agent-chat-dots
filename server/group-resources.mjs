import { multicaGroupPort } from "./providers/multica/group-port.mjs";
import { createHash } from "node:crypto";
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const secret =
  /(?:github_pat_[A-Za-z0-9_]{15,}|gh[pousr]_[A-Za-z0-9]{20,}|\bBearer\s+\S+|\b(?:sk|vercel)_[A-Za-z0-9]{20,})/;
const canonicalRepo = (value) =>
  String(value || "")
    .replace(/^git@github.com:/, "https://github.com/")
    .replace(/\.git\/?$/, "")
    .replace(/\/$/, "");
const object = (value) =>
  value && typeof value === "object" && !Array.isArray(value);
const text = (value, label, max = 512) => {
  if (
    typeof value !== "string" ||
    value.length > max ||
    /[\x00-\x1f\x7f]/.test(value) ||
    secret.test(value)
  )
    fail(400, `${label}格式无效；请填写位置引用，不要粘贴凭据正文`);
  return value.trim();
};
const keys = (value, allowed) => {
  if (!object(value) || Object.keys(value).some((k) => !allowed.includes(k)))
    fail(400, "资源字段无效；仅支持文件位置与 Issue 引用");
};
const localPath = (value, label) => {
  const p = text(value, label);
  if (
    p &&
    (!/^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\)/.test(p) ||
      p.split(/[\\/]/).includes(".."))
  )
    fail(400, `${label}请使用绝对路径或 ~/ 路径，不含上级目录跳转`);
  return p;
};
const runtimeID = (value) => text(value ?? "", "所属机器", 100);
const array = (v, label) => {
  if (!Array.isArray(v) || v.length > 8) fail(400, `${label}最多 8 个`);
  return v;
};
export const resourceFingerprint = (value) =>
  createHash("sha256")
    .update(JSON.stringify(value || {}))
    .digest("hex");

export async function validateGroupResources(value, upstream, workspace) {
  const port = multicaGroupPort(upstream);
  keys(value, ["repository", "artifacts", "credentials", "issues"]);
  const result = { credentials: [], issues: [] };
  if (value.repository) {
    const r = value.repository;
    keys(r, ["url", "branch", "local_path", "runtime_id"]);
    let url = text(r.url || "", "GitHub 仓库");
    const match = url.match(
      /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
    );
    if (
      url &&
      (!match || [match[1], match[2]].some((v) => v === "." || v === ".."))
    )
      fail(400, "请填写 GitHub 仓库地址，不包含凭据或查询参数");
    if (url) url = `https://github.com/${match[1]}/${match[2]}`;
    const branch = text(r.branch || "main", "主分支", 128);
    if (
      !branch ||
      /[\s~^:?*\[\\]|\.\.|@\{|\/\//.test(branch) ||
      /[/.]$|^\//.test(branch) ||
      branch.endsWith(".lock")
    )
      fail(400, "主分支名称无效");
    const local_path = localPath(r.local_path || "", "项目工作目录"),
      runtime_id = runtimeID(r.runtime_id);
    if (local_path && !runtime_id) fail(400, "项目目录需要指定所属机器");
    if (url || local_path)
      result.repository = { url, branch, local_path, runtime_id };
  }
  if (value.artifacts) {
    const r = value.artifacts;
    keys(r, ["local_path", "runtime_id", "public_base_url"]);
    const local_path = localPath(r.local_path || "", "外链文件目录"),
      runtime_id = runtimeID(r.runtime_id);
    const public_base_url = text(r.public_base_url || "", "外链地址前缀");
    if (public_base_url) {
      let url;
      try {
        url = new URL(public_base_url);
      } catch {
        fail(400, "外链地址前缀无效");
      }
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        fail(400, "外链地址前缀不支持凭据、签名参数或片段");
    }
    if (local_path && !runtime_id) fail(400, "外链文件目录需要指定所属机器");
    if (local_path || public_base_url)
      result.artifacts = { local_path, runtime_id, public_base_url };
  }
  for (const r of array(value.credentials ?? [], "凭据引用")) {
    keys(r, ["label", "runtime_id", "file_path", "env_vars", "issue_id"]);
    const label = text(r.label, "凭据名称", 60),
      file_path = localPath(r.file_path || "", "凭据文件位置"),
      runtime_id = runtimeID(r.runtime_id),
      issue_id = text(r.issue_id || "", "工具库 Issue", 36);
    if (!label || (!file_path && !issue_id))
      fail(400, "凭据引用需要名称及文件位置或工具库 Issue");
    if (file_path && !runtime_id) fail(400, "凭据文件需要指定所属机器");
    if (
      !Array.isArray(r.env_vars) ||
      r.env_vars.length > 8 ||
      r.env_vars.some(
        (v) =>
          typeof v !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(v),
      )
    )
      fail(400, "只填写环境变量名，例如 GH_TOKEN，不含变量值");
    result.credentials.push({
      label,
      file_path,
      runtime_id,
      env_vars: [...new Set(r.env_vars)],
      issue_id,
    });
  }
  for (const r of array(value.issues ?? [], "关联 Issue")) {
    keys(r, ["id", "purpose"]);
    result.issues.push({
      id: text(r.id, "Issue ID", 36),
      purpose: text(r.purpose || "", "Issue 用途", 120),
    });
  }
  const issueIDs = [
    ...new Set([
      ...result.issues.map((r) => r.id),
      ...result.credentials.map((r) => r.issue_id).filter(Boolean),
    ]),
  ];
  for (const id of issueIDs)
    if (!/^[\da-f]{8}-[\da-f-]{27}$/i.test(id))
      fail(400, "请通过搜索选择可访问的 Issue");
  const runtimeIDs = [
    ...new Set(
      [
        result.repository?.runtime_id,
        result.artifacts?.runtime_id,
        ...result.credentials.map((r) => r.runtime_id),
      ].filter(Boolean),
    ),
  ];
  if (runtimeIDs.length) {
    const runtimes = await port.runtimes();
    if (
      !Array.isArray(runtimes) ||
      runtimeIDs.some((id) => !runtimes.some((r) => r.id === id))
    )
      fail(400, "部分运行时不可访问，请重新选择所属机器");
  }
  await Promise.all(
    issueIDs.map(async (id) => {
      const issue = await port.issue(id);
      if (
        issue.id !== id ||
        (issue.workspace_id && issue.workspace_id !== workspace)
      )
        fail(403, "关联 Issue 不属于当前工作区或不可访问");
    }),
  );
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 4000)
    fail(400, "资源引用超过上下文预算，请缩短路径说明或减少引用（最多 4KB）");
  return result;
}

export async function bindNativeResources(group, project, upstream) {
  const port = multicaGroupPort(upstream);
  if (!group.project_ids.includes(project)) fail(400, "请先将项目关联到群聊");
  const r = group.resources?.repository;
  if (!r?.local_path || !r.runtime_id || !r.url)
    fail(400, "请先保存 GitHub 仓库、主分支、工作目录和所属机器");
  const [runtimes, response] = await Promise.all([
    port.runtimes(),
    port.projectResources(project),
  ]);
  const runtime = runtimes.find((rt) => rt.id === r.runtime_id);
  if (!runtime?.daemon_id)
    fail(409, "所选运行时尚未提供机器标识，不能绑定项目执行目录");
  if (!Array.isArray(response.resources)) fail(502, "项目资源响应格式无效");
  const directories = response.resources.filter(
    (x) =>
      x.resource_type === "local_directory" &&
      x.resource_ref?.daemon_id === runtime.daemon_id,
  );
  if (directories.some((x) => x.resource_ref.local_path !== r.local_path))
    fail(
      409,
      "该项目在此机器已绑定其他目录；请先在项目资源中确认并调整，不会自动覆盖",
    );
  const github = response.resources.find(
    (x) =>
      x.resource_type === "github_repo" &&
      canonicalRepo(x.resource_ref?.url) === r.url,
  );
  const put = async (type, resource, ref) => {
    if (
      resource &&
      Object.entries(ref).every(([k, v]) => resource.resource_ref?.[k] === v)
    )
      return resource;
    return port.upsertProjectResource(project, type, resource, ref);
  };
  // Preflight conflicts before writes. Partial native success is retained and
  // reconciled on retry; no local 'bound' claim until both native reads match.
  await put("github_repo", github, {
    url: r.url,
    ref: r.branch,
    default_branch_hint: r.branch,
  });
  await put("local_directory", directories[0], {
    local_path: r.local_path,
    daemon_id: runtime.daemon_id,
    execution_mode: "in_place",
  });
  const check = await port.projectResources(project);
  const local = check.resources?.find(
    (x) =>
      x.resource_type === "local_directory" &&
      x.resource_ref?.daemon_id === runtime.daemon_id &&
      x.resource_ref?.local_path === r.local_path &&
      (x.resource_ref.execution_mode || "in_place") === "in_place",
  );
  const repo = check.resources?.find(
    (x) =>
      x.resource_type === "github_repo" &&
      x.resource_ref?.url === r.url &&
      x.resource_ref.ref === r.branch,
  );
  if (!local || !repo)
    fail(502, "项目资源绑定结果待确认，请刷新后重试；不会重复创建相同资源");
  return {
    project_id: project,
    daemon_id: runtime.daemon_id,
    local_resource_id: local.id,
    repository_resource_id: repo.id,
    fingerprint: resourceFingerprint(group.resources),
    verified_at: new Date().toISOString(),
  };
}
