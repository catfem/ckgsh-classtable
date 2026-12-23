import { cached, pruneCache } from "./cache";
import { dueSubscriptions, markSent, pruneMagicLinks, type Subscription } from "./db";
import { dailyHtml, sendMails, weeklyHtml, type DayPeriods, type Mail } from "./email";
import { errorMessage, log } from "./http";
import { findWeek, taipeiToday, type ParsedTimetable, type Today } from "./parse";
import { fetchMeta } from "./source";
import { getMeta, getTimetable } from "./timetable";

type Ctx = Pick<ExecutionContext, "waitUntil">;

const DAY_MS = 24 * 3600_000;

function dayPeriods(timetable: ParsedTimetable, day: number): DayPeriods {
  return {
    day: `週${timetable.days[day]}`,
    periods: timetable.periods.map((period, index) => ({
      ...period,
      courses: timetable.schedule.find((c) => c.period === index && c.day === day)?.courses ?? [],
    })),
  };
}

const hasCourses = (day: DayPeriods) => day.periods.some((p) => p.courses.length > 0);

/** This week's timetable for a subscription; null when its term is not in session today. */
async function weekTimetable(env: Env, ctx: Ctx, sub: Subscription, today: Today): Promise<ParsedTimetable | null> {
  const meta = await getMeta(env, ctx, sub.term);
  const week = findWeek(meta.value.weeks, today.date);
  if (!week) return null;
  // Mail cannot be corrected later, so ask the source first and use a saved copy only if it is down.
  const ttl = { fresh: 5 * 60_000, stale: 0 };
  return (await getTimetable(env, ctx, { ...sub, week }, ttl)).value;
}

/** Builds today's mail for a subscription, or null when there is nothing to tell. */
export async function buildMail(
  env: Env,
  ctx: Ctx,
  sub: Subscription,
  to: string,
  today: Today
): Promise<Mail | null> {
  const timetable = await weekTimetable(env, ctx, sub, today);
  if (!timetable) return null;
  const date = today.date.replaceAll("-", "/");

  if (sub.frequency === "weekly") {
    const days = timetable.days.map((_, i) => dayPeriods(timetable, i)).filter(hasCourses);
    if (!days.length) return null;
    return { to, subject: `本週課表 — ${sub.label}`, html: weeklyHtml(sub.label, date, days) };
  }
  if (today.weekday === 0) return null;
  const day = dayPeriods(timetable, today.weekday - 1);
  if (!hasCourses(day)) return null;
  return { to, subject: `今日課表 ${date} — ${sub.label}`, html: dailyHtml(sub.label, date, day) };
}

/**
 * Cron entry point. It runs twice each morning; a delivered subscription is marked with the
 * date, so the second run only picks up what the first one could not deliver.
 */
export async function runDaily(env: Env, ctx: Ctx, now: number): Promise<void> {
  const today = taipeiToday(now);

  // Warm the lists every visitor needs, so the first one of the day does not wait.
  await cached(env, ctx, "meta:current", { fresh: 5 * 60_000, stale: 0 }, () => fetchMeta(env, null)).catch((e) =>
    log("error", "warm-up failed", { error: errorMessage(e) })
  );

  if (today.weekday !== 0) {
    const mails: (Mail & { id: number })[] = [];
    for (const sub of await dueSubscriptions(env.DB, today.date, today.weekday === 1)) {
      try {
        const mail = await buildMail(env, ctx, sub, sub.email, today);
        if (mail) mails.push({ ...mail, id: sub.id });
      } catch (e) {
        log("error", "building mail failed", { subscription: sub.id, error: errorMessage(e) });
      }
    }
    let sent = 0;
    await sendMails(env, mails, async ({ id }, error) => {
      if (error) return log("error", "sending mail failed", { subscription: id, error });
      sent++;
      await markSent(env.DB, id, today.date);
    });
    log("info", "notifications done", { date: today.date, due: mails.length, sent });
  }

  await Promise.all([pruneCache(env.DB, 90 * DAY_MS), pruneMagicLinks(env.DB)]);
}
