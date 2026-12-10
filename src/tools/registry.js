// ─── The hub's tools ─────────────────────────────────────────────────────────
// To add a tool: build it in src/tools/<name>/, then add one entry here.
//   id         URL + tile key (#/<id>)
//   fullScreen tool draws its own layout (otherwise it's wrapped in the hub header)
//   adminOnly  hide the tile from field crew
//   superOnly  only the super admin (Jacob) sees it
//   allow      extra check, e.g. (u) => u.is_admin || u.can_view_plans
import TimeCardTool from "./timecard/TimeCard.jsx"
import JobsTool from "./jobs/JobsTool.jsx"
import Announcements from "./announcements/Announcements.jsx"
import Resources from "./resources/Resources.jsx"
import Crew from "./crew/Crew.jsx"
import Schedule from "./schedule/Schedule.jsx"
import TimeOff from "./timeoff/TimeOff.jsx"
import Messages from "./messages/Messages.jsx"
import Inventory from "./inventory/Inventory.jsx"
import Users from "./users/Users.jsx"
import Offers from "./offers/Offers.jsx"
import Proposals from "./proposals/Proposals.jsx"
import Customers from "./customers/Customers.jsx"
import Plans from "./plans/Plans.jsx"
import Suggestions from "./suggestions/Suggestions.jsx"
import Training from "./training/Training.jsx"
import Formation from "./formation/Formation.jsx"

export const TOOLS = [
  { id: "timecard",      name: "TimeCard",      icon: "clock",     desc: "Clock in and out, timecards, T&M sheets", component: TimeCardTool, fullScreen: true },
  { id: "schedule",      name: "Schedule",      icon: "calendar",  desc: "Who's on which job this week",            component: Schedule },
  { id: "jobs",          name: "Jobs",          icon: "briefcase", desc: "Job info, progress photos, and updates",  component: JobsTool },
  { id: "inventory",     name: "Inventory",     icon: "box",       desc: "Stock, tools, and materials issued to jobs", component: Inventory },
  { id: "messages",      name: "Messages",      icon: "message",   desc: "Crew chat and direct messages",           component: Messages },
  { id: "announcements", name: "Announcements", icon: "megaphone", desc: "Company news and reminders",              component: Announcements },
  { id: "plans",         name: "Plans & Files", icon: "layers",    desc: "Plan sets, specs, and submittals for each job", component: Plans, allow: (u) => u.is_admin || u.can_view_plans },
  { id: "resources",     name: "Resources",     icon: "folder",    desc: "Safety docs, forms, spec sheets, links",  component: Resources },
  { id: "training",      name: "Training",      icon: "book",      desc: "Curriculum, lessons, quizzes, and your hours log", component: Training },
  { id: "timeoff",       name: "Time Off",      icon: "sun",       desc: "Request days off, see approvals",         component: TimeOff },
  { id: "suggestions",   name: "Suggestion Box", icon: "bulb",     desc: "Ideas to make the hub and the job better", component: Suggestions },
  { id: "proposals",     name: "Proposals",     icon: "file",      desc: "Walkthrough and email-lead proposals with AI pricing", component: Proposals, adminOnly: true, allow: (u) => u.is_super || u.can_propose },
  { id: "customers",     name: "Customers",     icon: "contact",   desc: "Customers, GCs, vendors, W\u20119s, and insurance", component: Customers, adminOnly: true },
  { id: "formation",     name: "Formation",     icon: "checklist", desc: "Company setup checklist: licenses, numbers, logins, and who's handling what", component: Formation, adminOnly: true, allow: (u) => u.is_super || u.can_formation },
  { id: "offers",        name: "Offers",        icon: "file",      desc: "Employment offer letters: build, send, e-sign", component: Offers, adminOnly: true },
  { id: "users",         name: "Users & Logins", icon: "lock",   desc: "Add logins, reset passwords, turn access on or off", component: Users, superOnly: true },
  { id: "crew",          name: "The Crew",      icon: "users",     desc: "Profiles, birthdays, who's who",          component: Crew },
]
