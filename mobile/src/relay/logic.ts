// The phone page's logic that doesn't touch a page: reading a reply's Markdown, naming what an agent is doing, merging
// conversation updates, and Flow's routing. Both are plain scripts that attach themselves to the global object, as in
// the browser and the computer's tests.
require('../../../public/phone-logic.js');
require('../../../public/routing.js');

export type Span = { type: 'text' | 'code' | 'bold' | 'italic' | 'link'; text: string; href?: string };
export type Block =
  | { type: 'code'; language: string; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'rule' }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'quote'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'paragraph'; text: string };

type Logic = {
  spans(text: string): Span[];
  blocks(markdown: string): Block[];
  describeStep(raw: string): string;
  mergeMessages<T extends { id: string }>(current: T[], update: { delta?: boolean; messages?: T[] }): T[];
  duration(ms: number): string;
  requestId(source: Crypto): string;
  shortPath(value: string): string;
};

export const L = (globalThis as any).relayPhoneLogic as Logic;
export const Routing = (globalThis as any).relayRouting as { route(input: Record<string, unknown>): any; modeNames?: Record<string, string> };
