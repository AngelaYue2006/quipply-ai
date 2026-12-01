import { useState } from 'react';
import { Card } from '../../components/ui';
import { useToast } from '../../components/toast';
import { saveTheme, useTheme, type Theme } from '../../theme';

const OPTIONS: { value: Theme; label: string; help: string }[] = [
  { value: 'observe', label: 'Observe', help: 'Glass, black and white with emerald. The default.' },
  { value: 'classic', label: 'Classic', help: 'The previous look: dark slate with violet.' },
];

/** Settings › Appearance: the theme applies at once and is saved to the settings file (it survives restarts). */
export function Appearance() {
  const theme = useTheme();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const choose = async (t: Theme) => {
    if (t === theme || saving) return;
    setSaving(true);
    try {
      await saveTheme(t);
    } catch (e) {
      toast(`Couldn't save the theme: ${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card className="appearance-card" title="Appearance" description="How the dashboard looks. Applies straight away and is saved on this computer's settings file.">
      <fieldset className="theme-options" aria-busy={saving}>
        <legend className="sr-only">Theme</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} className={`theme-option${theme === o.value ? ' is-selected' : ''}`}>
            <input type="radio" name="theme" value={o.value} checked={theme === o.value} onChange={() => void choose(o.value)} />
            <span className={`theme-swatch is-${o.value}`} aria-hidden="true"><span /><span /><span /></span>
            <span>
              <span className="theme-option-label">{o.label}</span>
              <span className="theme-option-help">{o.help}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </Card>
  );
}
