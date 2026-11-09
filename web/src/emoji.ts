// The chat's emoji set: a short, work-minded list rather than the full Unicode table,
// grouped as the picker shows them. Each name is what the search matches and what a
// screen reader announces.
// [emoji, name]
export type Emoji = [emoji: string, name: string];
export const EMOJI_GROUPS: [group: string, list: Emoji[]][] = [
  ['Smileys', [
    ['😀', 'grinning'], ['😃', 'smiley'], ['😄', 'smile'], ['😁', 'beaming'], ['😆', 'laughing'], ['😅', 'sweat smile'],
    ['😂', 'tears of joy'], ['🙂', 'slight smile'], ['😉', 'wink'], ['😊', 'blush'], ['😇', 'halo'], ['😍', 'heart eyes'],
    ['🤩', 'star struck'], ['😘', 'kiss'], ['😋', 'yum'], ['😎', 'cool'], ['🤔', 'thinking'], ['🤨', 'raised eyebrow'],
    ['😐', 'neutral'], ['🙄', 'eye roll'], ['😏', 'smirk'], ['😬', 'grimace'], ['😌', 'relieved'], ['😔', 'pensive'],
    ['😴', 'sleeping'], ['😷', 'mask'], ['🥳', 'party'], ['😮', 'open mouth'], ['😲', 'astonished'], ['😳', 'flushed'],
    ['🥺', 'pleading'], ['😢', 'crying'], ['😭', 'sobbing'], ['😤', 'huffing'], ['😡', 'angry'], ['🤯', 'mind blown']
  ]],
  ['Hands', [
    ['👍', 'thumbs up'], ['👎', 'thumbs down'], ['👌', 'ok hand'], ['✌️', 'victory'], ['🤞', 'fingers crossed'], ['🙏', 'thank you'],
    ['👏', 'clap'], ['🙌', 'raised hands'], ['💪', 'strong'], ['👋', 'wave'], ['🤝', 'handshake'], ['✋', 'raised hand'],
    ['👀', 'eyes'], ['🫡', 'salute'], ['🤷', 'shrug'], ['🙋', 'hand up']
  ]],
  ['Work', [
    ['✅', 'done'], ['☑️', 'checked'], ['❌', 'cross'], ['⚠️', 'warning'], ['📌', 'pin'], ['📎', 'paperclip'],
    ['📄', 'document'], ['📁', 'folder'], ['📊', 'chart'], ['📈', 'trending up'], ['📅', 'calendar'], ['⏰', 'alarm'],
    ['⏳', 'hourglass'], ['🔧', 'wrench'], ['🛠️', 'tools'], ['🏗️', 'construction'], ['🚧', 'roadworks'], ['🚚', 'truck'],
    ['📦', 'package'], ['💡', 'idea'], ['🔒', 'locked'], ['🔑', 'key'], ['📷', 'camera'], ['🗺️', 'map'],
    ['📍', 'location'], ['💰', 'money'], ['🧾', 'receipt'], ['✏️', 'pencil'], ['📝', 'memo'], ['📞', 'phone']
  ]],
  ['Symbols', [
    ['❤️', 'heart'], ['💚', 'green heart'], ['💯', 'hundred'], ['🔥', 'fire'], ['⭐', 'star'], ['✨', 'sparkles'],
    ['🎉', 'celebrate'], ['🎯', 'target'], ['🚀', 'rocket'], ['❓', 'question'], ['❗', 'exclamation'], ['💬', 'speech'],
    ['🔔', 'bell'], ['➡️', 'right arrow'], ['⬆️', 'up arrow'], ['🔁', 'repeat']
  ]]
];

const RECENT_KEY = 'pm-emoji-recent';
// Recently used, newest first. Browser storage can be missing or blocked; the picker
// then simply has no Recent row.
export function recentEmoji(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string').slice(0, 16) : [];
  } catch {
    return [];
  }
}
export function rememberEmoji(e: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 16)));
  } catch { /* storage unavailable */ }
}
export const emojiName = (() => {
  const m = new Map(EMOJI_GROUPS.flatMap(([, list]) => list));
  return (e: string) => m.get(e) || 'emoji';
})();

// A message that is only one to three emoji shows large, as people expect from a chat.
const ONLY_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|‍|️|\s)+$/u;
export function isJumbo(text: string) {
  if (!text || !ONLY_EMOJI.test(text)) return false;
  const count = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.trim())].filter((s) => s.segment.trim()).length;
  return count > 0 && count <= 3;
}
