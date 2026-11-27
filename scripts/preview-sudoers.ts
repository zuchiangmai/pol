// The sudoers file of the account that installs the preview's releases on
// polis.exe.xyz (DEPLOY_ACCOUNT in deploy/polis.exe.xyz/runner.env), made from
// what deploy/polis.exe.xyz/install.sh runs through sudo: `install.sh
// privileged` prints those command lines, one a line, with every argument
// fixed. Each becomes the command's absolute path (COMMANDS) followed by
// exactly those arguments, so the account may run these lines as root and no
// other. Nobody writes this file by hand; deploy/polis.exe.xyz/runner-setup.sh
// makes it from the install.sh of the commit it is run from, on the machine
// (GNU mv's flags differ from the BSD ones install.sh uses on macOS), and
// installs it as /etc/sudoers.d/<account>.
//
//   bash install.sh privileged | node scripts/preview-sudoers.ts <account> [<made from>]
//       prints the file. <made from> (a commit) goes into its first lines.
//       Exits 1, saying why, when a line cannot be written (a command with no
//       path in COMMANDS, an argument sudoers would read as a pattern), 2 on
//       a wrong command line.
//
// It imports nothing but Node's own modules: it runs from a checkout with no
// dependencies installed.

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

// A user name sudoers reads as it is, and a file name sudoers.d does not skip (no dot, no trailing ~).
const ACCOUNT = /^[a-z_][a-z0-9_-]*$/;
// What an argument may hold: no wildcard, quote, comment or negation that sudoers would read.
const WORD = /^[A-Za-z0-9_./=:,+@%-]+$/;

/** An argument as sudoers reads it literally: these four are escaped in a command's arguments. */
function literal(word: string): string {
  return word.replace(/[\\,:=]/g, (found) => `\\${found}`);
}

/** One line of `install.sh privileged` as a sudoers command. Throws when it cannot be written. */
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
  // No arguments in sudoers means any; "" means none.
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

// ---- the command line -------------------------------------------------------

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
