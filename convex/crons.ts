import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// One hour after n8n's daily 09:00 UTC reminder run: flag it if no results came back.
crons.daily("check overdue reminder run", { hourUTC: 10, minuteUTC: 0 }, internal.automation.checkReminderRun, {});

export default crons;
