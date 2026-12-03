import assert from "node:assert/strict";
import test from "node:test";
import { serviceDefinition } from "../scripts/service.mjs";

const unix = {
  appPath: "/opt/Agent Chat & Sol",
  node: "/opt/Node 24/bin/node",
  config: "/var/local/agent %dollar$HOME/service.env",
  logs: "/var/local/agent & sol/logs",
};

test("launchd uses the foreground Node process, keeps it alive and encodes XML paths", () => {
  const plist = serviceDefinition("darwin", unix);
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
  assert.match(plist, /<string>\/opt\/Node 24\/bin\/node<\/string>/);
  assert.match(
    plist,
    /<string>\/opt\/Agent Chat &amp; Sol\/server\/index\.mjs<\/string>/,
  );
  assert.match(
    plist,
    /<string>\/var\/local\/agent &amp; sol\/logs\/gateway\.log<\/string>/,
  );
});
test("systemd preserves literal env file paths and supervises a foreground process", () => {
  const unit = serviceDefinition("linux", unix);
  assert.match(
    unit,
    /^ExecStart=:"\/opt\/Node 24\/bin\/node" "--env-file=\/var\/local\/agent %%dollar\$HOME\/service\.env"/m,
  );
  assert.match(unit, /^Restart=always$/m);
  assert.match(unit, /^UMask=0077$/m);
});
test("Task Scheduler starts the user's gateway at login and periodically runs it if absent", () => {
  const windows = {
    appPath: String.raw`C:\Agent Chat & Sol`,
    node: String.raw`C:\Program Files\nodejs\node.exe`,
    config: String.raw`C:\Users\Tester\Agent Chat Sol\service.env`,
    logs: String.raw`C:\Users\Tester\Agent Chat Sol\logs`,
    sid: "S-1-5-21-123-456-789-1000",
  };
  const task = serviceDefinition("win32", windows);
  assert.ok(task.includes("<Command>" + windows.node + "</Command>"));
  assert.ok(task.includes("&quot;--env-file=" + windows.config + "&quot;"));
  assert.ok(
    task.includes(
      String.raw`C:\Agent Chat &amp; Sol\scripts\windows-service-entry.mjs&quot;`,
    ),
  );
  assert.ok(task.includes("<UserId>" + windows.sid + "</UserId>"));
  assert.match(task, /<LogonType>InteractiveToken<\/LogonType>/);
  assert.match(task, /<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert.match(task, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
  assert.match(task, /<LogonTrigger><UserId>[^<]+<\/UserId><\/LogonTrigger>/);
  assert.match(
    task,
    /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/,
  );
  assert.match(task, /<StartWhenAvailable>true<\/StartWhenAvailable>/);
  assert.match(
    task,
    /<TimeTrigger>\s*<Repetition><Interval>PT1M<\/Interval><\/Repetition>\s*<StartBoundary>[\d:T-]+Z<\/StartBoundary>\s*<\/TimeTrigger>/,
  );
  assert.throws(
    () => serviceDefinition("win32", { ...windows, sid: "<sid>" }),
    /SID/,
  );
});
