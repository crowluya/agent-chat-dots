// Whole-computer mode exposes readable files, not credential stores or virtual
// process/device files. This is a path guard, not a secret-content scanner.
export function protectedComputerPath(absolute) {
  const value = absolute.replace(/^\/System\/Volumes\/Data(?=\/|$)/i, "");
  if (/^\/(?:dev|proc|sys|run|tmp)(?:\/|$)/i.test(value)) return true;
  if (/^\/private\/(?:var|tmp)(?:\/|$)/i.test(value)) return true;
  if (/^\/System\/Volumes\/(?:Preboot|VM|Update|Recovery)(?:\/|$)/i.test(value))
    return true;
  if (
    /\/(?:etc|private\/etc)\/(?:ssh|ssl\/private|security|pam\.d)(?:\/|$)/i.test(
      value,
    )
  )
    return true;
  if (
    /\/Library\/(?:Application Support|Preferences|Containers|Group Containers|Safari|Caches|Mail|Messages|Accounts|IdentityServices)(?:\/|$)/i.test(
      value,
    )
  )
    return true;
  return value
    .split("/")
    .some((part) =>
      /^(?:Keychains|keyrings|Cookies|Login Data|Web Data|Local State|logins\.json|key[34]\.db|cookies\.sqlite|shadow|gshadow|master\.passwd|sudoers(?:\.d)?|codex-home|claude-home|\.mozilla|\.thunderbird|\.password-store|\.(?:bash|zsh|python)_history)$/i.test(
        part,
      ),
    );
}
