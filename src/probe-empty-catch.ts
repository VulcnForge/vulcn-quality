export function probe(text: string): void {
  try {
    JSON.parse(text);
  } catch {}
}
