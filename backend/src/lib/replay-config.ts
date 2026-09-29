/** The original's config, then the replay's speed, then the overrides; a null override removes the key so its default applies. */
export function replayConfig(original: Record<string, unknown>, speed: number, overrides: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...original, speed };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return merged;
}
