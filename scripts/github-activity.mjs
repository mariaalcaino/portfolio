// Refreshes src/data/githubActivity.json: the GitHub activity the About page draws. RUN IT BEFORE EVERY DEPLOY (the page shows this
// snapshot as it is: it never talks to GitHub, and nothing refreshes the file by itself).
//
//   node scripts/github-activity.mjs                 # the GitHub account the `gh` command-line tool is logged in as, the last 3 months
//   node scripts/github-activity.mjs --login=name    # another account
//   node scripts/github-activity.mjs --months=3      # how far back (1 to 12)
//
// It asks GitHub (GraphQL, contributionsCollection) through the `gh` tool; without `gh`, set a GITHUB_TOKEN environment variable and
// pass --login too. It asks for the last TWELVE months and keeps the requested ones: GitHub shades a day by its quartile within the
// range it was asked for, so the squares get the same shades as the profile page, which shows a year.
//
// What is saved: per day a count and GitHub's colour level, plus the total and the number of active days. Nothing else: no repository
// names (private ones included) and no commit messages. The counts are the same ones the public profile graph shows (GitHub includes
// private activity in them, as numbers only, when the account's "Include private contributions" profile setting is on; it is on for
// this account).

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../src/data/githubActivity.json", import.meta.url));
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const QUERY = `
query($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    login
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar {
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
}`;

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const day = (d) => d.toISOString().slice(0, 10);

/** The same day of the month `months` earlier (the last day of that month when it is shorter: 31 May minus 3 months is 28 February). */
function monthsBefore(date, months) {
  const first = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(date.getUTCDate(), lastDay)));
}

function viaGh(variables) {
  const fields = Object.entries(variables).flatMap(([k, v]) => ["-f", `${k}=${v}`]);
  try {
    return JSON.parse(execFileSync("gh", ["api", "graphql", "-f", `query=${QUERY}`, ...fields], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch (error) {
    // GraphQL errors come back on stdout with a failing exit status: pass them on as an answer
    const answer = String(error.stdout || "").trim();
    if (answer.startsWith("{")) return JSON.parse(answer);
    if (error.code === "ENOENT") return null; // `gh` is not installed
    throw new Error(`The \`gh\` tool failed: ${String(error.stderr || error.message).trim()} (log in with \`gh auth login\`)`);
  }
}

async function viaToken(variables) {
  if (!process.env.GITHUB_TOKEN) throw new Error("The `gh` tool is not installed and there is no GITHUB_TOKEN variable.");
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "portfolio-github-activity" },
    body: JSON.stringify({ query: QUERY, variables }),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return response.json();
}

const monthsArg = arg("months") ?? "3";
if (!/^\d+$/.test(monthsArg) || Number(monthsArg) < 1 || Number(monthsArg) > 12) fail("--months must be a whole number from 1 to 12.");
const months = Number(monthsArg);

const to = new Date();
const keepFrom = day(monthsBefore(to, months));
const askFrom = monthsBefore(to, 12);

let login = arg("login");
if (!login) {
  try {
    login = execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    fail("Pass --login=<github user name> (the `gh` tool is not available or not logged in).");
  }
}

const variables = { login, from: `${day(askFrom)}T00:00:00Z`, to: `${day(to)}T23:59:59Z` };
let result;
try {
  result = viaGh(variables) ?? (await viaToken(variables));
} catch (error) {
  fail(error.message);
}
if (result.errors?.length) fail(result.errors.map((e) => e.message).join("; "));
const user = result.data?.user;
if (!user) fail(`No GitHub user called "${login}"`);

const days = user.contributionsCollection.contributionCalendar.weeks
  .flatMap((week) => week.contributionDays)
  .map((d) => ({ d: d.date, c: d.contributionCount, l: LEVELS[d.contributionLevel] ?? 0 }))
  .filter((d) => d.d >= keepFrom);

const snapshot = {
  login: user.login,
  from: days[0].d,
  to: days[days.length - 1].d,
  totals: {
    contributions: days.reduce((sum, d) => sum + d.c, 0),
    activeDays: days.filter((d) => d.c > 0).length,
  },
  days,
};

writeFileSync(OUT, `${JSON.stringify(snapshot)}\n`);
console.log(`${user.login}: ${snapshot.from} to ${snapshot.to}, ${snapshot.totals.contributions} contributions on ${snapshot.totals.activeDays} of ${days.length} days -> src/data/githubActivity.json`);
