import type { CSSProperties } from "react";
import activity from "../data/githubActivity.json";
import { useLang, type Lang } from "../i18n/LanguageContext";
import "./GithubActivity.css";

/*
 * The last few months of GitHub activity (three, as the snapshot is made now), drawn like GitHub's own contribution graph (same squares, colours and spacing): one
 * square per day, a column per week, Sunday on top, month names above and Mon/Wed/Fri on the left. The numbers come from
 * src/data/githubActivity.json, a snapshot that `node scripts/github-activity.mjs` refreshes before a deploy: the page never talks
 * to GitHub. The snapshot holds counts only (no repository names).
 */

type Day = { d: string; c: number; l: number };
const days = activity.days as Day[];
const total = activity.totals.contributions;
// how many months the snapshot spans (3 for a 92-day one): the heading is built from the data, not typed
const months = Math.max(1, Math.round((Date.parse(activity.to) - Date.parse(activity.from)) / 86_400_000 / 30.44));
const profile = `github.com/${activity.login}`;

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

  // the dates the snapshot covers, as the hover text of the heading ("Sep 4 – Dec 4, 2026")
  const range =
    lang === "es"
      ? `${format(lang, activity.from, { day: "numeric", month: "short" }).replace(".", "")} – ${format(lang, activity.to, { day: "numeric", month: "short", year: "numeric" }).replace(".", "")}`
      : `${format(lang, activity.from, { month: "short", day: "numeric" })} – ${format(lang, activity.to, { month: "short", day: "numeric", year: "numeric" })}`;

  return (
    <section className="gh-activity" aria-labelledby="gh-activity-title">
      <h2 id="gh-activity-title" className="about-group-title" title={range}>
        {t.heading(total, months)}
      </h2>

      {/* the squares only repeat the heading's number, so screen readers skip them */}
      <div className="gh-scroll" aria-hidden="true" tabIndex={-1}>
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

      <div className="gh-footer">
        <a href={`https://${profile}`} target="_blank" rel="noreferrer">
          {profile} ↗
        </a>
        <p className="gh-legend" aria-hidden="true">
          {t.less}
          {[0, 1, 2, 3, 4].map((level) => (
            <span key={level} className="gh-dot" data-level={level} />
          ))}
          {t.more}
        </p>
      </div>
    </section>
  );
}
