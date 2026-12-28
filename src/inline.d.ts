/** `inline:` imports are bundled to a single script string by scripts/build.mjs. */
declare module 'inline:*' {
  const source: string;
  export default source;
}

/** Inside an `inline:` bundle a stylesheet arrives as its text and a font as a data address. */
declare module '*.css' {
  const text: string;
  export default text;
}
declare module '*?raw' {
  const text: string;
  export default text;
}
/** Long texts that are kept as documents of their own. */
declare module '*.md' {
  const text: string;
  export default text;
}
declare module 'toastr';
declare module '*?inline' {
  const text: string;
  export default text;
}
