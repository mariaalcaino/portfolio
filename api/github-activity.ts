/// <reference types="node" />
// Vercel Function: GET /api/github-activity -> the last three months of the owner's GitHub contributions, as counts per day.
// The About page asks for it when it opens and swaps it in for the snapshot it ships with (src/data/githubActivity.json), so the graph
// follows GitHub within minutes and nobody has to deploy. If this function fails for any reason the page simply keeps the snapshot.
//
// The secret lives only in a Vercel environment variable, never in the browser bundle:
//   GITHUB_ACTIVITY_TOKEN  required  a GitHub personal access token that can read the profile: a classic token with ONLY the
//                                    `read:user` scope is enough (GitHub > Settings > Developer settings > Personal access tokens).
//                                    It cannot read or change any repository. Without it this function answers 503 and the page
//                                    keeps its snapshot. Changing the variable needs a new deployment to take effect.
//
// What leaves this function: the account name, the dates and, per day, a count and GitHub's colour level (0 to 4), plus two totals.
// Never repository names, commit messages or anything else GitHub knows (private activity counts as numbers only, exactly as on the
// public profile graph, when the account's "Include private contributions" profile setting is on).
//
// GitHub is asked for the last TWELVE months and the last three are kept: GitHub shades a day by its quartile within the range it was
// asked for, so this gives the profile page's shades (give or take one shade on a few days, since the profile spans a few more days).
// Same logic as scripts/github-activity.mjs.
//
// Replies are JSON: the snapshot { login, from, to, totals: { contributions, activeDays }, days: [{ d, c, l }] } on success, or
// { ok: false, code } with a short, non-sensitive word on failure (the real cause only goes to the Vercel function logs).
//
// How often GitHub is asked: the answer is cached 15 minutes at Vercel's edge (and 5 in the browser), with no stale-while-revalidate, so
// a visitor never sees numbers older than that. The edge cache is keyed by the whole URL, so a request with a made-up query string would
// miss it; every function instance therefore also remembers its last good answer for 5 minutes and answers from memory until then. A
// Vercel Firewall rate-limit rule for this path is the next step if it is ever abused.

const LOGIN = "mariaalcaino";
const MONTHS = 3;
const GRAPHQL_URL = "https://api.github.com/graphql";
const UPSTREAM_TIMEOUT_MS = 8000;
const MEMO_MS = 5 * 60 * 1000;
const ONE_DAY = 86_400_000;
const MAX_DAY_COUNT = 100_000;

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

const LEVELS = new Map<string, number>([
  ["NONE", 0],
  ["FIRST_QUARTILE", 1],
  ["SECOND_QUARTILE", 2],
  ["THIRD_QUARTILE", 3],
  ["FOURTH_QUARTILE", 4],
]);

type Day = { d: string; c: number; l: number };
type GitHubDay = { date?: unknown; contributionCount?: unknown; contributionLevel?: unknown };

let memo: { at: number; body: string } | undefined; // this instance's last good answer

const failure = (status: number, code: string): Response =>
  new Response(JSON.stringify({ ok: false, code }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

const success = (body: string, head: boolean): Response =>
  new Response(head ? null : body, {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=900" },
  });

const day = (date: Date): string => date.toISOString().slice(0, 10);

/** The same day of the month `months` earlier (the last day of that month when it is shorter: 31 May minus 3 months is 28 February). */
function monthsBefore(date: Date, months: number): Date {
  const first = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(date.getUTCDate(), lastDay)));
}

/** GitHub's calendar, read defensively: anything that is not exactly what was asked for becomes `null` (the page then keeps its snapshot). */
function daysFrom(answer: unknown): Day[] | null {
  const weeks = (answer as { data?: { user?: { contributionsCollection?: { contributionCalendar?: { weeks?: unknown } } } } })?.data?.user
    ?.contributionsCollection?.contributionCalendar?.weeks;
  if (!Array.isArray(weeks)) return null;
  const days: Day[] = [];
  for (const week of weeks) {
    const list = (week as { contributionDays?: unknown })?.contributionDays;
    if (!Array.isArray(list)) return null;
    for (const entry of list as GitHubDay[]) {
      const date = entry?.date;
      const count = entry?.contributionCount;
      const level = typeof entry?.contributionLevel === "string" ? LEVELS.get(entry.contributionLevel) : undefined;
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(count) || (count as number) < 0 || (count as number) > MAX_DAY_COUNT || level === undefined) return null;
      days.push({ d: date, c: count as number, l: level });
    }
  }
  return days;
}

/** One entry per day, each the day after the one before (no gaps, no repeats). */
const consecutive = (days: Day[]): boolean => days.every((entry, i) => i === 0 || Date.parse(entry.d) - Date.parse(days[i - 1].d) === ONE_DAY);

export default {
  async fetch(request: Request): Promise<Response> {
    const now = new Date();
    if (request.method !== "GET" && request.method !== "HEAD") return failure(405, "method");
    const head = request.method === "HEAD";

    const token = process.env.GITHUB_ACTIVITY_TOKEN;
    if (!token) {
      console.error("[github-activity] GITHUB_ACTIVITY_TOKEN is not set in this Vercel environment");
      return failure(503, "not_configured");
    }

    if (memo && now.getTime() - memo.at < MEMO_MS) return success(memo.body, head);

    const keepFrom = day(monthsBefore(now, MONTHS));
    const variables = { login: LOGIN, from: `${day(monthsBefore(now, 12))}T00:00:00Z`, to: `${day(now)}T23:59:59Z` };

    let upstream: Response;
    try {
      upstream = await fetch(GRAPHQL_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "portfolio-github-activity" },
        body: JSON.stringify({ query: QUERY, variables }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch (error) {
      console.error("[github-activity] GitHub unreachable", error instanceof Error ? error.name : "unknown error"); // the kind of error only: never its text
      return failure(502, "upstream_unreachable");
    }

    if (!upstream.ok) {
      console.error("[github-activity] GitHub refused the request", upstream.status); // 401 = the token is wrong, expired or revoked
      return failure(502, `upstream_${upstream.status}`);
    }

    let answer: unknown;
    try {
      answer = await upstream.json();
    } catch (error) {
      console.error("[github-activity] unreadable answer", error instanceof Error ? error.name : "unknown error");
      return failure(502, "bad_answer");
    }
    if ((answer as { errors?: unknown[] })?.errors?.length) {
      console.error("[github-activity] GitHub answered with errors");
      return failure(502, "upstream_errors");
    }

    const days = daysFrom(answer)?.filter((entry) => entry.d >= keepFrom);
    // enough days, one per day, and ending today (or yesterday, around midnight): anything else is not the calendar that was asked for
    if (!days || days.length < 28 || !consecutive(days) || days[days.length - 1].d < day(new Date(now.getTime() - ONE_DAY)) || days[days.length - 1].d > day(now)) {
      console.error("[github-activity] GitHub's answer has no usable calendar");
      return failure(502, "bad_answer");
    }

    const body = JSON.stringify({
      login: LOGIN,
      from: days[0].d,
      to: days[days.length - 1].d,
      totals: { contributions: days.reduce((sum, entry) => sum + entry.c, 0), activeDays: days.filter((entry) => entry.c > 0).length },
      days,
    });
    memo = { at: now.getTime(), body };
    return success(body, head);
  },
};
