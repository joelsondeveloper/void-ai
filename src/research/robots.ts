/**
 * A simple robots.txt reader (RFC 9309, without the optional extensions). The agent reads a page only when the
 * site does not disallow it for "VoidResearch" or, when no group names it, for "*". A missing, unreadable or slow
 * robots.txt allows everything, as the RFC says for 4xx and as most crawlers do for errors.
 */
export const robotsAgent = "voidresearch";

interface Rule { allow: boolean; pattern: string }

function groups(text: string): { agents: string[]; rules: Rule[] }[] {
  const found: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | undefined;
  let collectingAgents = false;
  for (const raw of text.split(/\r?\n/).slice(0, 2_000)) {
    const line = raw.replace(/#.*$/, "").trim();
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const field = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").trim();
    if (field === "user-agent") {
      if (!current || !collectingAgents) { current = { agents: [], rules: [] }; found.push(current); }
      current.agents.push(value.toLowerCase());
      collectingAgents = true;
    } else if ((field === "allow" || field === "disallow") && current) {
      collectingAgents = false;
      // An empty Disallow allows everything; it adds no rule.
      if (value) current.rules.push({ allow: field === "allow", pattern: value });
    }
  }
  return found;
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const regex = new RegExp("^" + body.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""));
  return regex.test(path);
}

/** True when the path (with its query) may be read. */
export function robotsAllows(text: string, path: string, agent = robotsAgent): boolean {
  const all = groups(text);
  const mine = all.filter(({ agents }) => agents.some((name) => name !== "*" && agent.includes(name)));
  const chosen = mine.length ? mine : all.filter(({ agents }) => agents.includes("*"));
  let best: Rule | undefined;
  for (const rule of chosen.flatMap(({ rules }) => rules)) {
    if (!matches(rule.pattern, path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}
