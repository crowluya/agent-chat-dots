import { t as translate } from "./i18n.ts";
import { Badge } from "./ui";
import {
  quotaDate,
  resetCardStatus,
  type CodexResetCards,
} from "./quota-model";

export function CodexResetCardsView({
  data,
  now,
}: {
  data: CodexResetCards;
  now: number;
}) {
  const warning = !["ok", "unconfigured"].includes(data.state);
  return (
    <section
      className="quota-reset-cards"
      aria-label={translate("Codex 重置卡")}
    >
      <header>
        <h3>{translate("重置卡")}</h3>
        <strong>
          {data.availableCount === null
            ? translate("可用张数未知")
            : translate("可用 {0} 张", [data.availableCount])}
        </strong>
        {data.state !== "ok" && (
          <Badge tone={warning ? "orange" : "gray"}>
            {data.isStale
              ? translate("上次已知数据")
              : data.state === "unconfigured"
                ? translate("未关联账户")
                : translate("查询未成功")}
          </Badge>
        )}
      </header>
      {data.message && (
        <p
          className={`quota-message ${warning ? "warning" : ""}`}
          role="status"
        >
          {data.message}
          {data.isStale && translate(" 重置卡保留上次成功查询结果。")}
        </p>
      )}
      {data.cards.length > 0 ? (
        <details className="quota-reset-card-details">
          <summary>
            {translate("查看重置卡记录（")}
            {data.cards.length}）
          </summary>
          <ul className="quota-reset-card-list">
            {data.cards.map((card) => {
              const status = resetCardStatus(card, now);
              return (
                <li key={card.id}>
                  <div className="quota-reset-card-title">
                    <span>
                      {card.type === "codex_rate_limits"
                        ? translate("完整额度重置")
                        : translate("其他额度重置")}
                    </span>
                    <Badge
                      tone={status === translate("可用") ? "green" : "gray"}
                    >
                      {status}
                    </Badge>
                  </div>
                  <dl>
                    <div>
                      <dt>{translate("到期时间")}</dt>
                      <dd>
                        {card.expiresAt ? (
                          <time dateTime={card.expiresAt}>
                            {quotaDate(card.expiresAt, true)}
                          </time>
                        ) : (
                          translate("未提供")
                        )}
                      </dd>
                    </div>
                    {card.grantedAt && (
                      <div>
                        <dt>{translate("发放时间")}</dt>
                        <dd>
                          <time dateTime={card.grantedAt}>
                            {quotaDate(card.grantedAt, true)}
                          </time>
                        </dd>
                      </div>
                    )}
                    {card.redeemedAt && (
                      <div>
                        <dt>{translate("使用时间")}</dt>
                        <dd>
                          <time dateTime={card.redeemedAt}>
                            {quotaDate(card.redeemedAt, true)}
                          </time>
                        </dd>
                      </div>
                    )}
                    {card.redeemStartedAt && !card.redeemedAt && (
                      <div>
                        <dt>{translate("开始处理")}</dt>
                        <dd>
                          <time dateTime={card.redeemStartedAt}>
                            {quotaDate(card.redeemStartedAt, true)}
                          </time>
                        </dd>
                      </div>
                    )}
                  </dl>
                </li>
              );
            })}
          </ul>
        </details>
      ) : (
        data.state === "ok" && (
          <p className="quota-reset-card-note">
            {translate("服务商未返回重置卡记录。")}
          </p>
        )
      )}
      <p className="quota-reset-card-note">
        {data.fetchedAt && (
          <>
            {translate("最近查询")}{" "}
            <time dateTime={data.fetchedAt}>{quotaDate(data.fetchedAt)}</time>{" "}
            ·{" "}
          </>
        )}
        {translate("可用张数以最近同步结果为准。这里只查询，不会使用重置卡。")}
      </p>
    </section>
  );
}
