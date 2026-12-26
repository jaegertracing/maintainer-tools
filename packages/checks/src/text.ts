// `countText` forms the plural by appending `s`, so a caller passes only a
// noun whose plural is formed that way.
export function countText(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
