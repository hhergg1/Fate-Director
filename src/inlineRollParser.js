const TAG_BODY = String.raw`([\[【])\s*[rR](?:([+-])(?!\d))?(?:([+-]\d+))?(?:\s*[:：]\s*([^\]】]+?))?\s*([\]】])`;
const START_REGEX = new RegExp(`^\\s*${TAG_BODY}`);
const END_REGEX = new RegExp(`${TAG_BODY}\\s*$`);

function buildSpec(match) {
  const openBracket = match[1];
  const closeBracket = match[5];
  if (!openBracket || !closeBracket) return null;

  const advFlag = match[2] || '';
  let modifier = match[3] ? Number(match[3]) : 0;
  let intent = (match[4] || '').trim();

  if (!match[3] && intent) {
    const trailMod = intent.match(/^(.*?)\s*([+-]\d+)$/);
    if (trailMod) {
      intent = trailMod[1].trim();
      modifier = Number(trailMod[2]);
    }
  }

  let mode = 'normal';
  if (advFlag === '+') mode = 'adv';
  else if (advFlag === '-') mode = 'dis';

  return {
    raw: match[0].trim(),
    mode,
    modifier: Number.isFinite(modifier) ? modifier : 0,
    intent,
  };
}

export function stripInlineRoll(text) {
  const input = String(text ?? '');
  if (!input.trim()) {
    return { cleanText: input, rollSpec: null };
  }

  const endMatch = input.match(END_REGEX);
  if (endMatch) {
    const rollSpec = buildSpec(endMatch);
    const cleanText = input.slice(0, endMatch.index).trimEnd();
    return { cleanText, rollSpec };
  }

  const startMatch = input.match(START_REGEX);
  if (startMatch) {
    const rollSpec = buildSpec(startMatch);
    const cleanText = input.slice(startMatch[0].length).trimStart();
    return { cleanText, rollSpec };
  }

  return { cleanText: input, rollSpec: null };
}

export function detectInlineRoll(text) {
  const { rollSpec } = stripInlineRoll(text);
  return rollSpec;
}
