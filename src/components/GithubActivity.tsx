import { useEffect, useState, type CSSProperties } from "react";
import activity from "../data/githubActivity.json";
import { useLang, type Lang } from "../i18n/LanguageContext";
import "./GithubActivity.css";

/*
 * The last few months of GitHub activity (three), drawn like GitHub's own contribution graph (same squares, colours and spacing): one
 * square per day, a column per week, Sunday on top, month names above and Mon/Wed/Fri on the left. The direct link to the GitHub profile
 * sits above the graph and the Less/More legend under it; the count and the period are only the graph's description for screen readers.
 *
 * The page opens with a snapshot that ships with the site (src/data/githubActivity.json, refreshed by `node scripts/github-activity.mjs`
 * before a deploy), so the graph is there at once, and then asks the Vercel function /api/github-activity for the live numbers (cached
 * 15 minutes at the edge) and swaps them in when they arrive. If the function answers anything unexpected, or does not answer (no
 * token set yet, GitHub down, offline), the snapshot stays. Both hold counts only (no repository names).
 */

type Day = { d: string; c: number; l: number };
type Snapshot = { login: string; from: string; to: string; totals: { contributions: number; activeDays: number }; days: Day[] };

const bundled: Snapshot = activity;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY = 86_400_000;

/** The live answer is used only if it is exactly what the page expects: same account, consecutive days, sane counts and levels, a total that adds up. */
function usable(json: unknown): json is Snapshot {
  const s = json as Partial<Snapshot> | null;
  if (!s || typeof s !== "object" || s.login !== bundled.login || !Array.isArray(s.days)) return false;
  const list = s.days as Partial<Day>[];
  if (list.length < 28 || list.length > 400) return false;
  let sum = 0;
  for (let i = 0; i < list.length; i++) {
    const { d, c, l } = list[i] ?? {};
    if (typeof d !== "string" || !DAY.test(d) || !Number.isInteger(c) || (c as number) < 0 || !Number.isInteger(l) || (l as number) < 0 || (l as number) > 4) return false;
    if (i > 0 && Date.parse(d) - Date.parse(list[i - 1].d as string) !== ONE_DAY) return false;
    sum += c as number;
  }
  return s.from === list[0].d && s.to === list[list.length - 1].d && s.totals?.contributions === sum;
}

let lastLive: Snapshot | undefined; // the last valid live answer: a second visit to About in the same session starts from it, not from the older snapshot

function useActivity(): Snapshot {
  const [data, setData] = useState<Snapshot>(lastLive ?? bundled);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/github-activity", { signal: controller.signal, headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((json: unknown) => {
        if (usable(json)) {
          lastLive = json;
          setData(json);
        }
      })
      .catch(() => {}); // offline, no token set yet, GitHub unreachable, or no function at all (npm run dev): the snapshot stays
    return () => controller.abort();
  }, []);
  return data;
}

const LOCALE = { en: "en-US", es: "es-CL" } as const;

const plural = (n: number, one: string, many: string, locale: string = LOCALE.en) => `${n.toLocaleString(locale)} ${n === 1 ? one : many}`;

const copy = {
  en: {
    heading: (n: number, months: number) => `${plural(n, "contribution", "contributions")} in the last ${months === 1 ? "month" : `${months} months`}`,
    less: "Less",
    more: "More",
    weekdays: ["Mon", "Wed", "Fri"],
    // GitHub's own wording for a square: "13 contributions on October 22nd."
    cell: (n: number, date: string) => `${n === 0 ? "No contributions" : plural(n, "contribution", "contributions")} on ${date}.`,
  },
  es: {
    heading: (n: number, months: number) => `${plural(n, "contribución", "contribuciones", LOCALE.es)} en ${months === 1 ? "el último mes" : `los últimos ${months} meses`}`,
    less: "Menos",
    more: "Más",
    weekdays: ["Lun", "Mié", "Vie"],
    cell: (n: number, date: string) => `${n === 0 ? "Sin contribuciones" : plural(n, "contribución", "contribuciones", LOCALE.es)} el ${date}.`,
  },
} as const;

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function format(lang: Lang, iso: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(LOCALE[lang], { timeZone: "UTC", ...options }).format(utc(iso));
}

const ORDINAL = { one: "st", two: "nd", few: "rd", other: "th" } as const;

/** "October 22nd" in English, "22 de octubre" in Spanish. */
function longDate(lang: Lang, iso: string) {
  if (lang === "es") return format(lang, iso, { day: "numeric", month: "long" });
  const day = utc(iso).getUTCDate();
  return `${format(lang, iso, { month: "long" })} ${day}${ORDINAL[new Intl.PluralRules("en-US", { type: "ordinal" }).select(day) as keyof typeof ORDINAL]}`;
}

export default function GithubActivity() {
  const { lang } = useLang();
  const t = copy[lang];
  const data = useActivity();
  const { days } = data;
  // how many months the data spans (3 for a 92-day one): the graph's description is built from the data, not typed
  const months = Math.max(1, Math.round((Date.parse(data.to) - Date.parse(data.from)) / ONE_DAY / 30.44));
  const profile = `github.com/${data.login}`;

  // Sunday is the first row; the first day of the snapshot can fall anywhere in its week, so the first column starts part-way down.
  const offset = utc(days[0].d).getUTCDay();
  const cols = Math.floor((offset + days.length - 1) / 7) + 1;

  // A month name over the column that holds the 1st of the month (and over the first column, for the month the snapshot starts in).
  const monthLabels: { col: number; text: string }[] = [];
  days.forEach((day, i) => {
    if (i === 0 || day.d.endsWith("-01")) {
      monthLabels.push({ col: Math.floor((offset + i) / 7), text: capitalize(format(lang, day.d, { month: "short" }).replace(".", "")) });
    }
  });
  // two names closer than three columns would print over each other (a snapshot that starts on the 29th or later): keep the later one
  const labels = monthLabels.filter((label, i) => !monthLabels[i + 1] || monthLabels[i + 1].col - label.col >= 3);

  return (
    <section className="gh-activity" aria-label="GitHub">
      <a className="gh-link" href={`https://${profile}`} target="_blank" rel="noreferrer">
        {profile} ↗
      </a>

      {/* not shown as text (the squares and the link say it all), but read out to screen readers: the number and the period */}
      <div className="gh-scroll" role="img" aria-label={t.heading(data.totals.contributions, months)} tabIndex={-1}>
        <div className="gh-grid" style={{ "--cols": cols } as CSSProperties}>
          {labels.map(({ col, text }) => (
            <span key={col} className="gh-month" style={{ gridColumn: col + 2 }}>
              {text}
            </span>
          ))}
          {t.weekdays.map((name, i) => (
            <span key={name} className="gh-weekday" style={{ gridRow: 3 + i * 2 }}>
              {name}
            </span>
          ))}
          {days.map((day, i) => (
            <span
              key={day.d}
              className="gh-dot"
              data-level={day.l}
              title={t.cell(day.c, longDate(lang, day.d))}
              style={{ gridColumn: Math.floor((offset + i) / 7) + 2, gridRow: ((offset + i) % 7) + 2 }}
            />
          ))}
        </div>
      </div>

      <p className="gh-legend" aria-hidden="true">
        {t.less}
        {[0, 1, 2, 3, 4].map((level) => (
          <span key={level} className="gh-dot" data-level={level} />
        ))}
        {t.more}
      </p>
    </section>
  );
}
