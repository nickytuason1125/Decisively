import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/* Switch — the on/off control.
 *
 * A native checkbox renders the OS control (a blue tick on Windows), which is
 * the one browser default left inside an otherwise token-built UI. On is
 * carried by luminance — a bright ink track — never by the accent: the warm
 * mark is reserved for the photographer's judgements and the cyan for the
 * machine's.
 *
 * Renders a real <button role="switch"> so keyboard and screen readers get
 * the right semantics for free; the label and description are part of the
 * hit target, like the checkbox rows it replaces.
 */

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  title?: string;
}

export function Switch({ checked, onChange, label, description, disabled, title }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!checked)}
      className={cn(
        'group flex w-full items-start gap-3 rounded-sm text-left',
        'disabled:cursor-not-allowed disabled:opacity-reject',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'relative mt-px shrink-0 rounded-full border transition-colors duration-fast ease',
          checked ? 'border-transparent bg-ink' : 'border-line-strong bg-raised group-hover:border-ink-4',
        )}
        style={{ width: 'var(--w-switch)', height: 'var(--h-switch)' }}
      >
        <span
          className={cn(
            'absolute rounded-full transition-transform duration-fast ease',
            checked ? 'bg-well' : 'bg-ink-3',
          )}
          style={{
            width: 'var(--switch-knob)', height: 'var(--switch-knob)',
            top: 'calc((var(--h-switch) - 2px - var(--switch-knob)) / 2)',
            left: 'calc((var(--h-switch) - 2px - var(--switch-knob)) / 2)',
            transform: checked ? 'translateX(calc(var(--w-switch) - var(--h-switch)))' : 'none',
          }}
        />
      </span>
      <span className="min-w-0">
        <span className="block text-sm text-ink">{label}</span>
        {description && <span className="mt-1 block text-xs text-ink-3">{description}</span>}
      </span>
    </button>
  );
}
