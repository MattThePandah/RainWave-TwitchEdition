export function getEnvClean(name: string): string | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  // Trim and strip surrounding single/double quotes if present
  const trimmed = raw.trim();
  return trimmed.replace(/^['"](.*)['"]$/s, '$1').trim();
}

export function mask(value?: string, visible = 8): string {
  if (!value) return '';
  return value.substring(0, visible) + '...';
}

