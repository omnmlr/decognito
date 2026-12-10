// Validate the original ASCII input before folding its case.
export const usernamePattern = /^(?=.{3,24}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
export const usernamePrefixPattern =
  /^(?=.{0,24}$)(?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*-?)?$/;
export const usernameGuidance =
  "Use 3 to 24 ASCII letters, numbers or single hyphens. Start and end with a letter or number.";
export const reservedNames = [
  "abuse",
  "admin",
  "admins",
  "administration",
  "administrator",
  "administrators",
  "anonymous",
  "api",
  "cog",
  "decognito",
  "deleted",
  "help",
  "helpdesk",
  "login",
  "mod",
  "moderator",
  "moderators",
  "mods",
  "nobody",
  "official",
  "register",
  "root",
  "security",
  "settings",
  "staff",
  "superadmin",
  "support",
  "sysadmin",
  "system",
  "webmaster",
] as const;
const reserved = new Set<string>(reservedNames);

export function usernameIssue(value: string): string | undefined {
  if (!usernamePattern.test(value)) return usernameGuidance;
  const parts = value.toLowerCase().split("-");
  const stripNumbers = (part: string) => part.replace(/^[0-9]+|[0-9]+$/g, "");
  const compact = parts.join("");
  if (
    compact.includes("decognito") ||
    [...parts, compact].some((part) => reserved.has(stripNumbers(part)))
  ) {
    return "This name is reserved. Choose a different username.";
  }
}
