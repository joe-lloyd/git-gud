const SHA = /^[0-9a-f]{40,64}$/;

export const formatOf = (fields: string[]): string => `%x00${fields.join("%x00")}%x00`;

export function recordsOf(raw: string, fields: number): string[][] {
  const parts = raw.split("\0").slice(1);
  const size = fields + 1;
  return Array.from({ length: Math.ceil(parts.length / size) }, (_, index) => parts.slice(index * size, (index + 1) * size)).filter(([sha = ""]) => SHA.test(sha));
}
