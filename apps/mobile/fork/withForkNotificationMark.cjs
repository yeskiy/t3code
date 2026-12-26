const { withDangerousMod } = require("expo/config-plugins");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

/** The app resource replaces the T3 mark of the module `t3-agent-notifications`. */
module.exports = (config) =>
  withDangerousMod(config, [
    "android",
    (mod) => {
      const folder = join(mod.modRequest.platformProjectRoot, "app/src/main/res/values");
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "fork_drawables.xml"),
        '<resources><drawable name="agent_activity_mark">@drawable/notification_icon</drawable></resources>\n',
      );
      return mod;
    },
  ]);
