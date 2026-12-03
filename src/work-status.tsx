import { t as translate } from "./i18n.ts";
export function WorkStatus() {
  return (
    <span className="chat-work-status" role="status">
      <i aria-hidden="true" />
      {translate("正在工作")}
    </span>
  );
}
