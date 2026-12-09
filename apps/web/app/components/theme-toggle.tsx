import { THEMES, useTheme, type Theme } from '~/lib/theme';
import { MoonIcon, ScreenIcon, SunIcon } from './icons';

const LABELS: Record<Theme, { label: string; Icon: typeof SunIcon }> = {
  system: { label: 'System theme', Icon: ScreenIcon },
  light: { label: 'Light theme', Icon: SunIcon },
  dark: { label: 'Dark theme', Icon: MoonIcon },
};

/** Light, dark, or follow the system: a three-way radio group, usable with the keyboard. */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return (
    <div role="radiogroup" aria-label="Colour theme" className="inline-flex rounded-lg border border-border p-0.5">
      {THEMES.map((t) => {
        const { label, Icon } = LABELS[t];
        const checked = theme === t;
        return (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={label}
            title={label}
            onClick={() => setTheme(t)}
            className={`rounded-md p-1.5 ${checked ? 'bg-surface-2 text-text' : 'text-muted hover:text-text'}`}
          >
            <Icon />
          </button>
        );
      })}
    </div>
  );
}
