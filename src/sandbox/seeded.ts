/** Imported before any library: some of them keep the `Math.random` they find while loading. */
let source: () => number = () => 0.5;
export const useRandom = (next: () => number): void => { source = next; };
Math.random = () => source();
