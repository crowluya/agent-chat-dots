/** Deterministic fixtures shared by the displayed table and exported CSV. */
export const baseTokens = [4320510, 3182640, 1894320, 1560210, 1070640, 409000];
export function usageFactor(range: string): number {
  return range === "7" ? 0.24 : range === "90" ? 2.7 : 1;
}
export function usageRows(
  agents: { id: string; name: string }[],
  range: string,
) {
  return agents.slice(0, 6).map((agent, index) => {
    const total = Math.round(baseTokens[index] * usageFactor(range));
    const input = Math.round(total * (8741230 / 12437320));
    return {
      id: agent.id,
      name: agent.name,
      total,
      input,
      output: total - input,
    };
  });
}
export function usageCsv(
  agents: { id: string; name: string }[],
  range: string,
): string {
  // All names are untrusted user-editable strings. Quote CSV and neutralize formulas.
  const cell = (value: string) =>
    `"${(/^[\s]*[=+\-@\t\r]/.test(value) ? "'" : "") + value.replaceAll('"', '""')}"`;
  return (
    "\uFEFF智能体,总Token,输入Token,输出Token,统计天数,数据类型\n" +
    usageRows(agents, range)
      .map(
        (row) =>
          `${cell(row.name)},${row.total},${row.input},${row.output},${range},原型演示`,
      )
      .join("\n")
  );
}
