const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const multicaMember = (id) => ({
  key: id,
  source: "multica",
  native_id: id,
});

export const groupMembers = (group) =>
  group?.members ?? (group?.agent_ids ?? []).map(multicaMember);

export function parseGroupMembers(value) {
  if (!Array.isArray(value) || value.length > 30)
    throw Object.assign(Error("群成员格式无效或超过 30 位"), { status: 400 });
  const members = new Map();
  for (const member of value) {
    const { source, native_id: id } = member ?? {};
    if (
      typeof id !== "string" ||
      !id ||
      !["multica", "orca"].includes(source) ||
      (source === "orca" && !uuid.test(id)) ||
      (source === "multica" && id.startsWith("orca:"))
    )
      throw Object.assign(Error("群成员格式无效"), { status: 400 });
    const normalized =
      source === "orca"
        ? {
            key: `orca:bot:${id.toLowerCase()}`,
            source,
            native_id: id.toLowerCase(),
          }
        : multicaMember(id);
    if (member.key !== normalized.key)
      throw Object.assign(Error("群成员标识无效"), { status: 400 });
    members.set(normalized.key, normalized);
  }
  return [...members.values()];
}
