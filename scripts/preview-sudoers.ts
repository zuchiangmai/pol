import { readFileSync } from "node:fs";

/**
 * Where each command install.sh runs through sudo is on the machine (Ubuntu,
 * merged /usr): the path sudo finds through its secure_path. sudo compares
 * the file itself, so /bin/mv and /usr/bin/mv are one command there.
 */
export const COMMANDS: Readonly<Record<string, string>> = {
  "apt-get": "/usr/bin/apt-get",
  apparmor_parser: "/usr/sbin/apparmor_parser",
  cp: "/usr/bin/cp",
  env: "/usr/bin/env",
  install: "/usr/bin/install",
  ln: "/usr/bin/ln",
  mkdir: "/usr/bin/mkdir",
  mv: "/usr/bin/mv",
  nginx: "/usr/sbin/nginx",
  rm: "/usr/bin/rm",
  systemctl: "/usr/bin/systemctl",
  tar: "/usr/bin/tar",
};

/** The name the file gives the set of command lines. */
export const ALIAS = "POL_INSTALL";

const ACCOUNT = /^[a-z_][a-z0-9_-]*$/;
const WORD = /^[A-Za-z0-9_./=:,+@%-]+$/;

function literal(word: string): string {
  return word.replace(/[\\,:=]/g, (found) => `\\${found}`);
}

function command(line: string): string {
  const [name = "", ...args] = line.split(" ").filter((word) => word !== "");
  const path = COMMANDS[name];
  if (path === undefined) {
    throw new Error(
      `${name || "an empty line"} has no absolute path in COMMANDS (scripts/preview-sudoers.ts): "${line}" cannot be written`,
    );
  }
  for (const word of args) {
    if (!WORD.test(word)) throw new Error(`"${word}" in "${line}" is read by sudoers as more than itself: the line cannot be written`);
  }
  return args.length === 0 ? `${path} ""` : [path, ...args.map(literal)].join(" ");
}

/** The sudoers file that lets `account` run `lines` as root, without a password, and nothing else. */
export function sudoers(account: string, lines: readonly string[], madeFrom?: string): string {
  if (!ACCOUNT.test(account)) throw new Error(`"${account}" is not an account name sudoers.d takes`);
  if (lines.length === 0) throw new Error("no command lines: nothing to allow");
  const commands = lines.map(command);
  return [
    `# /etc/sudoers.d/${account}: what ${account} may run as root, the lines`,
    `# \`deploy/polis.exe.xyz/install.sh privileged\` prints${madeFrom ? ` (at ${madeFrom})` : ""}.`,
    "# Made by scripts/preview-sudoers.ts; not edited by hand. Made again by",
    "# deploy/polis.exe.xyz/runner-setup.sh sudoers.",
    `Cmnd_Alias ${ALIAS} = \\`,
    ...commands.map((cmd, index) => `    ${cmd}${index < commands.length - 1 ? ", \\" : ""}`),
    "",
    `${account} ALL=(root) NOPASSWD: ${ALIAS}`,
    "",
  ].join("\n");
}

if (import.meta.main) {
  const [account, madeFrom, ...rest] = process.argv.slice(2);
  if (!account || rest.length > 0) {
    console.error("usage: bash install.sh privileged | node scripts/preview-sudoers.ts <account> [<made from>]");
    process.exit(2);
  }
  const lines = readFileSync(0, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "");
  try {
    process.stdout.write(sudoers(account, lines, madeFrom));
  } catch (error) {
    console.error(`preview-sudoers: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
