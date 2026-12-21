// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import page from '../../../index.html?raw';

// Page-reading agents (Claude in Chrome and others) skip <head> and read the page text or accessibility tree
// from the top, often truncated: the notice must be the first thing they meet, before JavaScript runs.
const doc = new DOMParser().parseFromString(page, 'text/html');
const notice = doc.body.firstElementChild as HTMLElement;

describe('agent notice in index.html', () => {
  it('is the first element of <body>, before the app root', () => {
    expect(notice.id).toBe('agent-notice');
    expect(notice.nextElementSibling?.id).toBe('root');
  });

  it('is a named region an agent can search for', () => {
    expect(notice.tagName).toBe('SECTION');
    expect(notice.getAttribute('aria-label')).toBe('For AI agents');
  });

  it('names the JS API, its help call, the WebMCP tools and the guide', () => {
    const text = notice.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('window.modeling8d');
    expect(text).toContain('await modeling8d.help()');
    expect(text).toContain('WebMCP');
    expect(text).toContain('modeling8d_');
    expect(notice.querySelector('a')?.getAttribute('href')).toBe('./llms.txt');
  });

  it('is hidden visually but stays in the accessibility tree, without waiting for the stylesheet', () => {
    expect(notice.hasAttribute('hidden')).toBe(false);
    expect(notice.getAttribute('aria-hidden')).toBeNull();
    const style = notice.getAttribute('style') ?? '';
    expect(style).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden/);
    expect(style).toMatch(/clip-path\s*:\s*inset\(50%\)/);
    expect(style).toMatch(/position\s*:\s*absolute/);
  });
});
