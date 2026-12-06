// Generates self-hosted profile cards (stats, streak, languages) as SVGs,
// in a light and a dark variant, from the GitHub GraphQL API.
// Usage: GITHUB_TOKEN=... node scripts/generate-cards.mjs <username> <outDir>

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [, , USER = "rohitkumarrai7", OUT = "dist"] = process.argv;
const TOKEN = process.env.GITHUB_TOKEN;
if (!TOKEN) throw new Error("GITHUB_TOKEN is required");

async function gql(query, variables = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && !body.errors) return body.data;
    if (attempt === 3) throw new Error(`GraphQL failed: ${res.status} ${JSON.stringify(body.errors ?? body)}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

// ---------- data ----------

const profile = await gql(
  `query($login: String!) {
    user(login: $login) {
      name
      createdAt
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        totalCommitContributions
        restrictedContributionsCount
        contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }
      }
      repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, first: 100) {
        totalCount
        nodes {
          stargazerCount
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
            edges { size node { name color } }
          }
        }
      }
    }
  }`,
  { login: USER },
).then((d) => d.user);

const cc = profile.contributionsCollection;

// All-time contributions + full day list, one query per contribution year.
const days = [];
let allTime = 0;
for (const year of cc.contributionYears) {
  const d = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }
        }
      }
    }`,
    { login: USER, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  const cal = d.user.contributionsCollection.contributionCalendar;
  allTime += cal.totalContributions;
  for (const w of cal.weeks) days.push(...w.contributionDays);
}

const today = new Date().toISOString().slice(0, 10);
const timeline = [...new Map(days.map((d) => [d.date, d.contributionCount])).entries()]
  .filter(([date]) => date <= today)
  .sort(([a], [b]) => a.localeCompare(b));

let longest = 0, run = 0, longestEnd = null;
for (const [date, count] of timeline) {
  run = count > 0 ? run + 1 : 0;
  if (run > longest) { longest = run; longestEnd = date; }
}
// Current streak: today counts if it has contributions; a quiet "today" does not break it yet.
let current = 0;
for (let i = timeline.length - 1; i >= 0; i--) {
  const [date, count] = timeline[i];
  if (count > 0) current++;
  else if (date === today && current === 0) continue;
  else break;
}

const stars = profile.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0);

const langBytes = new Map();
for (const repo of profile.repositories.nodes) {
  for (const { size, node } of repo.languages.edges) {
    const prev = langBytes.get(node.name) ?? { size: 0, color: node.color || "#8b949e" };
    prev.size += size;
    langBytes.set(node.name, prev);
  }
}
const langTotal = [...langBytes.values()].reduce((s, l) => s + l.size, 0) || 1;
const languages = [...langBytes.entries()]
  .map(([name, { size, color }]) => ({ name, color, pct: (size / langTotal) * 100 }))
  .sort((a, b) => b.pct - a.pct)
  .slice(0, 8);

// ---------- rendering ----------

const THEMES = {
  dark: { bg: "#0d1117", border: "#30363d", title: "#58a6ff", text: "#c9d1d9", muted: "#8b949e", accent: "#a371f7", track: "#21262d" },
  light: { bg: "#ffffff", border: "#d0d7de", title: "#0969da", text: "#1f2328", muted: "#57606a", accent: "#8250df", track: "#eaeef2" },
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => new Intl.NumberFormat("en-US").format(n);
const fmtDate = (iso) => iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—";

function frame(t, w, h, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">
  <style>
    text { font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
  </style>
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="10" fill="${t.bg}" stroke="${t.border}"/>
  <text x="24" y="36" font-size="17" font-weight="600" fill="${t.title}">${esc(title)}</text>
${body}
</svg>
`;
}

function statsCard(t) {
  const rows = [
    ["Contributions (last year)", cc.contributionCalendar.totalContributions],
    ["Commits (last year)", cc.totalCommitContributions + cc.restrictedContributionsCount],
    ["Pull requests", profile.pullRequests.totalCount],
    ["Issues", profile.issues.totalCount],
    ["Public repositories", profile.repositories.totalCount],
    ["Stars earned", stars],
  ];
  const body = rows.map(([label, value], i) => {
    const y = 72 + i * 28;
    return `  <g>
    <circle cx="30" cy="${y - 5}" r="4" fill="${t.accent}"/>
    <text x="44" y="${y}" font-size="14" fill="${t.text}">${label}</text>
    <text x="371" y="${y}" font-size="14" font-weight="700" fill="${t.text}" text-anchor="end">${fmt(value)}</text>
  </g>`;
  }).join("\n");
  return frame(t, 395, 245, "GitHub Stats", body);
}

function streakCard(t) {
  const cols = [
    { x: 85, value: fmt(allTime), label: "Total Contributions", sub: `${cc.contributionYears.at(-1)} – Present` },
    { x: 247, value: current, label: "Current Streak", sub: current === 1 ? "day" : "days", hero: true },
    { x: 410, value: longest, label: "Longest Streak", sub: `ended ${fmtDate(longestEnd)}` },
  ];
  const body = cols.map((c, i) => `  <g>
    ${c.hero ? `<circle cx="${c.x}" cy="108" r="44" fill="none" stroke="${t.accent}" stroke-width="5"/>` : ""}
    <text x="${c.x}" y="${c.hero ? 117 : 112}" font-size="${c.hero ? 28 : 26}" font-weight="700" fill="${c.hero ? t.accent : t.text}" text-anchor="middle">${c.value}</text>
    <text x="${c.x}" y="182" font-size="14" font-weight="600" fill="${t.text}" text-anchor="middle">${esc(c.label)}</text>
    <text x="${c.x}" y="202" font-size="12" fill="${t.muted}" text-anchor="middle">${esc(c.sub)}</text>
  </g>`).join("\n");
  const dividers = `  <line x1="166" y1="70" x2="166" y2="205" stroke="${t.border}"/>\n  <line x1="329" y1="70" x2="329" y2="205" stroke="${t.border}"/>`;
  return frame(t, 495, 225, "Contribution Streak", `${dividers}\n${body}`);
}

function languagesCard(t) {
  const barW = 347;
  let x = 24;
  const segments = languages.map((l) => {
    const w = Math.max((l.pct / 100) * barW, 2);
    const seg = `<rect x="${x.toFixed(2)}" y="56" width="${w.toFixed(2)}" height="10" fill="${l.color}"/>`;
    x += w;
    return seg;
  }).join("");
  const legend = languages.map((l, i) => {
    const cx = i % 2 === 0 ? 24 : 205;
    const cy = 96 + Math.floor(i / 2) * 26;
    return `  <g>
    <circle cx="${cx + 5}" cy="${cy - 4}" r="5" fill="${l.color}"/>
    <text x="${cx + 16}" y="${cy}" font-size="13" fill="${t.text}">${esc(l.name)} <tspan fill="${t.muted}">${l.pct.toFixed(1)}%</tspan></text>
  </g>`;
  }).join("\n");
  const h = 96 + Math.ceil(languages.length / 2) * 26;
  const body = `  <clipPath id="bar"><rect x="24" y="56" width="${barW}" height="10" rx="5"/></clipPath>
  <rect x="24" y="56" width="${barW}" height="10" rx="5" fill="${t.track}"/>
  <g clip-path="url(#bar)">${segments}</g>
${legend}`;
  return frame(t, 395, Math.max(h, 140), "Most Used Languages", body);
}

await mkdir(OUT, { recursive: true });
for (const [mode, t] of Object.entries(THEMES)) {
  await writeFile(join(OUT, `stats-${mode}.svg`), statsCard(t));
  await writeFile(join(OUT, `streak-${mode}.svg`), streakCard(t));
  await writeFile(join(OUT, `languages-${mode}.svg`), languagesCard(t));
}
console.log(JSON.stringify({ allTime, current, longest, stars, year: cc.contributionCalendar.totalContributions, languages: languages.map((l) => l.name) }));
