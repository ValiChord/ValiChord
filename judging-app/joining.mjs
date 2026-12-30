/**
 * joining.mjs: how people get into a contest. The organiser's phone shows a code,
 * each judge scans it and gives a name, and the organiser sees who is there.
 *
 * The code holds the secret that makes this group's private network, and the
 * organiser's key, so a judge's phone knows whose contests to believe. Anybody
 * who has the code can join. That is why the organiser sees every name, can take
 * one off, and every judge sees the whole list before scoring.
 *
 * No network code here, so every rule can be tested on its own.
 */
export const MAX_NAME = 40;
const CODE = /^valichord-judging:1:([0-9a-f]{32}):(uhCAk[\w-]{48})$/;

export const makeCode = ({ secret, organiser }) => `valichord-judging:1:${secret}:${organiser}`;
/** { secret, organiser }, or null if this is not one of our codes. */
export function readCode(text) {
  const [, secret, organiser] = CODE.exec(String(text ?? '').trim()) ?? [];
  return secret ? { secret, organiser } : null;
}
/** For the scanner: the joining code in this text, or why there is none. */
export function joinCodeIn(text) {
  if (readCode(text)) return { value: String(text).trim() };
  return { no: /#[rn]=/.test(text) ? 'That is the code of a result, not one for joining.' : 'That is not a code for joining a contest.' };
}
export const newSecret = () => [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

export const tidyName = s => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const alike = s => tidyName(s).toLowerCase();
/** What is wrong with a judge's name, or null. Letters nobody can see would let two people look the same. */
export function nameProblem(name) {
  if (typeof name !== 'string' || !name || name !== tidyName(name)) return 'Type your name.';
  if (name.length > MAX_NAME) return `Make your name shorter: ${MAX_NAME} letters at most.`;
  if (/[\p{C}\p{Default_Ignorable_Code_Point}]/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) return 'Use ordinary letters in your name.';
  if (['organiser', 'the organiser'].includes(alike(name))) return 'Use your own name, so nobody takes you for the organiser.';
  return null;
}
export const sameName = (a, b) => alike(a) === alike(b);

/**
 * The organiser's phone hears "hello, I am …". `judges` is its list, [{ name, key }].
 * Returns { judges, answer }: the new list, and the note to send back. Safe to repeat,
 * because a phone asks again until it is answered.
 */
export function hello(judges, from, m, max) {
  const name = m?.name, no = why => ({ judges, answer: { t: 'welcome', name, ok: false, why } });
  const problem = nameProblem(name), others = judges.filter(j => j.key !== from);
  if (problem) return no(problem);
  if (others.some(j => sameName(j.name, name))) return no(`Somebody called ${name} has already joined. Add another name or an initial.`);
  if (others.length >= max) return no(`There are already ${max} judges, which is the most there can be.`);
  const here = judges.find(j => j.key === from), answer = { t: 'welcome', name, ok: true };
  if (here?.name === name) return { judges, answer };
  return { judges: here ? judges.map(j => (j.key === from ? { name, key: from } : j)) : [...judges, { name, key: from }], answer };
}
