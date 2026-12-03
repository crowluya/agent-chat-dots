import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const label = "io.agentchatsol.gateway";
const unit = "agent-chat-sol.service";
const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const xml = (value) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character],
  );

function systemdQuote(value) {
  return (
    '"' +
    value.replace(/["\\%]/g, (character) => {
      if (character === "%") return "%%";
      return "\\" + character;
    }) +
    '"'
  );
}

function windowsArgument(value) {
  return (
    '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&") + '"'
  );
}

function windowsSystemTool(name) {
  const windows = process.env.SystemRoot || process.env.WINDIR;
  if (!windows || !path.win32.isAbsolute(windows))
    throw Error("SystemRoot or WINDIR must point to the Windows installation");
  return path.win32.join(windows, "System32", name);
}

export function serviceDefinition(
  platform,
  { appPath, node, config, logs, sid },
) {
  const platformPath = platform === "win32" ? path.win32 : path.posix;
  if ([appPath, node, config, logs].some((value) => /[\x00-\x1f]/.test(value)))
    throw Error("Service paths must not contain control characters");
  const args = [
    "--env-file=" + config,
    platformPath.join(appPath, "server/index.mjs"),
  ];
  if (platform === "darwin")
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>${[node, ...args].map((arg) => "<string>" + xml(arg) + "</string>").join("")}</array>
  <key>WorkingDirectory</key><string>${xml(appPath)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${xml(path.posix.join(logs, "gateway.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(path.posix.join(logs, "gateway-error.log"))}</string>
</dict>
</plist>
`;
  if (platform === "linux")
    return `# ${label}
[Unit]
Description=Agent Chat Sol
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=:${[node, ...args].map(systemdQuote).join(" ")}
Restart=always
RestartSec=5s
UMask=0077

[Install]
WantedBy=default.target
`;
  if (platform === "win32") {
    if (!/^S-1-(?:\d+-)*\d+$/.test(sid))
      throw Error("Invalid Windows user SID");
    const windowsArgs = [
      args[0],
      platformPath.join(appPath, "scripts/windows-service-entry.mjs"),
      platformPath.join(logs, "gateway.log"),
    ];
    const firstCheck = new Date(Date.now() + 30_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${label}</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><UserId>${sid}</UserId></LogonTrigger>
    <TimeTrigger>
      <Repetition><Interval>PT1M</Interval></Repetition>
      <StartBoundary>${firstCheck}</StartBoundary>
    </TimeTrigger>
  </Triggers>
  <Principals><Principal id="owner"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="owner"><Exec>
    <Command>${xml(node)}</Command>
    <Arguments>${xml(windowsArgs.map(windowsArgument).join(" "))}</Arguments>
    <WorkingDirectory>${xml(appPath)}</WorkingDirectory>
  </Exec></Actions>
</Task>
`;
  }
  throw Error(
    "Service installation supports macOS, Linux with systemd, and Windows",
  );
}

const run = (program, args, quiet = false) =>
  execFileSync(program, args, {
    encoding: "utf8",
    stdio: quiet ? "ignore" : "inherit",
  });
const check = (program, args) => {
  try {
    run(program, args, true);
    return true;
  } catch (error) {
    if (error.code) throw error;
    return false;
  }
};

function serviceManager(descriptor, sid) {
  const ctl = (...args) => run("systemctl", ["--user", ...args]);
  if (process.platform === "linux")
    return {
      install() {
        ctl("daemon-reload");
        ctl("enable", "--now", unit);
      },
      status: () => ctl("status", "--no-pager", unit),
      start: () => ctl("start", unit),
      stop: () => ctl("stop", unit),
      restart: () => ctl("restart", unit),
      unregister: () => ctl("disable", "--now", unit),
      reload: () => ctl("daemon-reload"),
    };
  if (process.platform === "darwin") {
    const domain = "gui/" + process.getuid();
    const target = domain + "/" + label;
    const loaded = () => check("launchctl", ["print", target]);
    const start = () => run("launchctl", ["bootstrap", domain, descriptor]);
    const stop = () => {
      if (loaded()) run("launchctl", ["bootout", target]);
    };
    return {
      install() {
        stop();
        start();
      },
      start() {
        if (!loaded()) start();
      },
      stop,
      status: () => run("launchctl", ["print", target]),
      restart() {
        if (loaded()) run("launchctl", ["kickstart", "-k", target]);
        else start();
      },
      unregister: stop,
    };
  }
  if (process.platform === "win32") {
    const taskName = "Agent Chat Sol (" + sid + ")";
    const schtasks = windowsSystemTool("schtasks.exe");
    const scheduler = (command, ...args) =>
      run(schtasks, [command, "/TN", taskName, ...args]);
    const start = () => {
      scheduler("/Change", "/Enable");
      scheduler("/Run");
    };
    const stop = () =>
      run(windowsSystemTool("WindowsPowerShell/v1.0/powershell.exe"), [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference = 'Stop'
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$task = $service.GetFolder('\\').GetTask('${taskName}')
$task.Enabled = $false
if ($task.GetInstances(0).Count -gt 0) { $task.Stop(0) }
$deadline = [DateTime]::UtcNow.AddSeconds(15)
while ($task.GetInstances(0).Count -gt 0) {
  if ([DateTime]::UtcNow -ge $deadline) { throw 'Timed out stopping Agent Chat Sol' }
  Start-Sleep -Milliseconds 250
}`,
      ]);
    return {
      install() {
        scheduler("/Create", "/XML", descriptor, "/F");
        scheduler("/Run");
      },
      status: () => scheduler("/Query", "/V", "/FO", "LIST"),
      start,
      stop,
      restart() {
        stop();
        start();
      },
      unregister() {
        stop();
        scheduler("/Delete", "/F");
      },
    };
  }
}

function quoteEnv(value) {
  const delimiter = ["'", "`", '"'].find((choice) => !value.includes(choice));
  if (!delimiter || /[\x00-\x1f]/.test(value))
    throw Error(
      "Cannot write APP_DATA_DIR automatically. Set it in the service env file.",
    );
  return delimiter + value + delimiter;
}

async function main([command, configPath, ...extra]) {
  if (
    !["install", "status", "start", "stop", "restart", "uninstall"].includes(
      command,
    ) ||
    (configPath && command !== "install") ||
    extra.length
  )
    throw Error(
      "Usage: npm run service -- install [existing-env-file] | status | start | stop | restart | uninstall",
    );
  const home = homedir();
  const platform = process.platform;
  let state, descriptor;
  if (platform === "darwin") {
    state = path.join(home, "Library", "Application Support", "Agent Chat Sol");
    descriptor = path.join(home, "Library", "LaunchAgents", label + ".plist");
  } else if (platform === "linux") {
    state = path.join(
      process.env.XDG_DATA_HOME || path.join(home, ".local/share"),
      "agent-chat-sol",
    );
    descriptor = path.join(
      process.env.XDG_CONFIG_HOME || path.join(home, ".config"),
      "systemd/user",
      unit,
    );
  } else if (platform === "win32") {
    state = path.join(
      process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"),
      "Agent Chat Sol",
    );
    descriptor = path.join(state, "task.xml");
  } else
    throw Error(
      "Service installation supports macOS, Linux with systemd, and Windows",
    );
  const sid =
    platform === "win32"
      ? execFileSync(
          windowsSystemTool("whoami.exe"),
          ["/user", "/fo", "csv", "/nh"],
          {
            encoding: "utf8",
          },
        ).match(/S-1-(?:\d+-)*\d+/)?.[0]
      : undefined;
  if (platform === "win32" && !sid)
    throw Error("Could not determine the Windows user SID");
  const manager = serviceManager(descriptor, sid);
  if (command === "install") {
    if (
      !(
        await stat(path.join(root, "dist", "index.html")).catch(() => null)
      )?.isFile()
    )
      throw Error("Run npm ci and npm run build before installing the service");
    const config = configPath
      ? path.resolve(configPath)
      : path.join(state, "service.env");
    const logs = path.join(state, "logs");
    const data = path.join(state, "data");
    await mkdir(state, { recursive: true, mode: 0o700 });
    await mkdir(logs, { recursive: true, mode: 0o700 });
    if (!configPath) {
      try {
        const example = await readFile(path.join(root, ".env.example"), "utf8");
        await writeFile(
          config,
          example + "\nAPP_DATA_DIR=" + quoteEnv(data) + "\n",
          {
            flag: "wx",
            mode: 0o600,
          },
        );
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    if (!(await stat(config)).isFile())
      throw Error("Expected an existing service env file");
    const settings = parseEnv(await readFile(config, "utf8"));
    if (!settings.APP_DATA_DIR || !path.isAbsolute(settings.APP_DATA_DIR))
      throw Error(
        "Set APP_DATA_DIR to an absolute private path in the service env file",
      );
    const definition = serviceDefinition(platform, {
      appPath: root,
      node: process.execPath,
      config,
      logs,
      sid,
    });
    await mkdir(path.dirname(descriptor), { recursive: true, mode: 0o700 });
    const previous = await lstat(descriptor).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    const encoding = platform === "win32" ? "utf16le" : "utf8";
    if (
      previous &&
      (!previous.isFile() ||
        !(await readFile(descriptor, encoding)).includes(label))
    )
      throw Error("Existing service definition belongs to another application");
    await writeFile(
      descriptor,
      platform === "win32" ? "\uFEFF" + definition : definition,
      {
        encoding,
        mode: 0o600,
      },
    );
    console.log("Configuration: " + config);
    manager.install();
  } else if (command === "uninstall") {
    const current = await readFile(
      descriptor,
      platform === "win32" ? "utf16le" : "utf8",
    );
    if (!current.includes(label))
      throw Error("Unrecognized service definition");
    manager.unregister();
    await unlink(descriptor);
    manager.reload?.();
  } else {
    await stat(descriptor);
    manager[command]();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
