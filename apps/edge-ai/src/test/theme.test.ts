import { describe, it, expect, beforeEach } from 'vitest';
import { initialTheme, setTheme, currentTheme } from '@/lib/theme';

describe('theme', () => {
  beforeEach(() => { localStorage.clear(); document.documentElement.className = ''; });

  it('uses ?theme= from the launcher first', () => {
    localStorage.setItem('edgeai.edge.theme', 'dark');
    expect(initialTheme('?theme=light')).toBe('light');
  });

  it('falls back to the saved choice, then dark', () => {
    expect(initialTheme('')).toBe('dark');
    setTheme('light');
    expect(initialTheme('')).toBe('light');
    expect(initialTheme('?theme=bogus')).toBe('light');
  });

  it('switches the class on <html>', () => {
    setTheme('light');
    expect(currentTheme()).toBe('light');
    setTheme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
