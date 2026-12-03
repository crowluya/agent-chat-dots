import { useState } from "react";
import { Icon } from "./ui";
import { runtimeProviderIcon } from "./runtime-provider-icon-model";
export function RuntimeProviderIcon({
  provider,
  small = false,
}: {
  provider: string;
  small?: boolean;
}) {
  const asset = runtimeProviderIcon(provider);
  const [failed, setFailed] = useState("");
  return (
    <span
      className={`runtime-provider-icon ${small ? "small" : ""}`}
      role="img"
      aria-label={provider || "Runtime"}
      data-runtime-provider={provider}
    >
      {asset && failed !== asset ? (
        <img src={asset} alt="" onError={() => setFailed(asset)} />
      ) : (
        <Icon name="terminal" size={small ? 20 : 26} />
      )}
    </span>
  );
}
