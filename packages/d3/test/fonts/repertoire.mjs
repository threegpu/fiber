// Only code points present in the pinned Roboto Regular source font.
export const defaultRepertoire = [
  ...Array.from({ length: 95 }, (_, index) => index + 0x20),
  ...Array.from({ length: 96 }, (_, index) => index + 0xa0),
  ...Array.from("↑↓−–—‘’“”…€‰", (character) => character.codePointAt(0)),
];
