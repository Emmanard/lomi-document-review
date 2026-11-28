export interface CollapsedText {
  /** Text with every run of whitespace replaced by a single space. */
  text: string;
  /** map[i] is the index in the original text of collapsed character i. */
  map: number[];
}

const isWhitespace = (ch: string): boolean => /\s/.test(ch);

/** Collapses whitespace runs to one space, remembering where each kept character came from. */
export function collapseWithMap(original: string): CollapsedText {
  let text = "";
  const map: number[] = [];
  let inRun = false;
  for (let i = 0; i < original.length; i++) {
    const ch = original.charAt(i);
    if (isWhitespace(ch)) {
      if (!inRun) {
        text += " ";
        map.push(i);
        inRun = true;
      }
    } else {
      text += ch;
      map.push(i);
      inRun = false;
    }
  }
  return { text, map };
}

/** Whitespace-collapsed and trimmed; case and punctuation are preserved. */
export function collapseWhitespace(s: string): string {
  return collapseWithMap(s).text.trim();
}
