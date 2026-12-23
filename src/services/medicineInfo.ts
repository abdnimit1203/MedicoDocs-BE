import data from '../data/medicines-bd.json';

/** What a Bangladeshi brand contains, from a bundled open list. Nothing is sent to another site. */
export interface IMedicineInfo {
  generic: string;
  /** Empty when several companies sell the same brand name. */
  company: string;
}

const brands = data.brands as unknown as Record<string, [number, number]>;

const FORM = /^(tab(let)?|cap(sule)?|syp|syr(up)?|susp(ension)?|inj(ection)?|supp(ository)?|oint(ment)?|cream|gel|drops?)\b[.\s:-]*/i;
const STRENGTH = /\s+\d[\d.,/+\s]*(mg|mcg|gm?|ml|iu|%)?\b.*$/i;

/** Exact names only: a near match could name the wrong medicine. */
export function findMedicine(written: string): IMedicineInfo | null {
  const name = written.trim().replace(FORM, '');
  for (const candidate of [name, name.replace(STRENGTH, '')]) {
    const key = candidate.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (key.length >= 2 && Object.hasOwn(brands, key)) {
      const [generic, company] = brands[key];
      return { generic: data.generics[generic], company: data.companies[company] ?? '' };
    }
  }
  return null;
}
