import {recordedMoments} from '../kernel/moments.js';
import type {LifeState} from '../kernel/types.js';

export function splitMomentReply(text:string) {
  // The existing composer sends this prefix as plain text. Keep the stored
  // message compatible and resolve authorship against the publication archive.
  const match = /^关于你这条说说「([\s\S]+?)」，\r?\n/u.exec(text);
  return match ? {quote:match[1], comment:text.slice(match[0].length)} : undefined;
}

export function quotedMoment(state:LifeState, quote:string) {
  const normalize = (text:string) => text.replace(/\r\n/g, '\n').trim();
  const target = normalize(quote);
  const matches = recordedMoments(state).filter(post => normalize(post.text) === target);
  // Text-only quotes cannot identify which publication was selected if a post was repeated.
  return matches.length === 1 ? matches[0] : undefined;
}
