/**
 * Swaps patients' names for codes (Person-1, Person-2…) before chat text goes
 * to Google, and back again afterwards. It covers names saved as the patient on
 * a record; other people named inside free-text notes are not recognised.
 */
export interface IAlias {
  code: string;
  name: string;
}

const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Titles and very common name parts would hide ordinary words or the wrong person.
const MIN_PART_LENGTH = 4;

export function buildAliases(names: string[]): IAlias[] {
  const unique = new Map<string, string>();
  for (const name of names) {
    const key = normalize(name);
    if (key && !unique.has(key)) unique.set(key, name.trim());
  }
  return [...unique.values()].map((name, i) => ({ code: `Person-${i + 1}`, name }));
}

export function maskNames(text: string, aliases: IAlias[]): string {
  const terms = new Map<string, string>();
  const partOwners = new Map<string, Set<string>>();
  for (const { code, name } of aliases) {
    terms.set(normalize(name), code);
    for (const part of normalize(name).split(' ')) {
      if (part.length < MIN_PART_LENGTH) continue;
      partOwners.set(part, (partOwners.get(part) ?? new Set()).add(code));
    }
  }
  // A single name part is only replaced when it can mean just one person.
  for (const [part, owners] of partOwners) {
    if (owners.size === 1 && !terms.has(part)) terms.set(part, [...owners][0]);
  }
  if (terms.size === 0) return text;

  const pattern = [...terms.keys()]
    .sort((a, b) => b.length - a.length)
    .map((term) => escapeRegex(term).replace(/ /g, '\\s+'))
    .join('|');
  // Unicode-aware word edges: \b does not work for Bangla letters.
  return text.replace(
    new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, 'giu'),
    (match) => terms.get(normalize(match)) ?? match
  );
}

export function revealNames(text: string, aliases: IAlias[]): string {
  const byCode = new Map(aliases.map((a) => [a.code, a.name]));
  return text.replace(/Person-\d+/g, (code) => byCode.get(code) ?? code);
}
